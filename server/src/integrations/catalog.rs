//! The operations of the public API, version 1, from `operations.json`. REST, OpenAPI and the MCP tools all come from
//! this list (ADR 10).

use std::sync::LazyLock;

use percent_encoding::percent_decode_str;
use serde::de::{DeserializeOwned, Error};
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value};

use super::input::Check;

#[derive(Deserialize)]
pub struct Catalog {
    pub mcp: Mcp,
    pub operations: Vec<Operation>,
}

#[derive(Deserialize)]
pub struct Mcp {
    /// supported protocol versions, newest first
    pub versions: Vec<String>,
    pub instructions: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Operation {
    /// name of the MCP tool and `operationId`
    pub name: String,
    pub method: String,
    /// path under `/api/v1`, parameters in `{braces}`
    pub path: String,
    pub tag: String,
    pub summary: String,
    pub description: Option<String>,
    pub module: Option<String>,
    /// one of these is needed
    pub permissions: Option<Vec<String>>,
    /// reaches many people or cannot be taken back (hint for MCP clients)
    #[serde(default)]
    pub destructive: bool,
    /// own code creates something (201)
    #[serde(default)]
    pub created: bool,
    #[serde(default)]
    pub ics: bool,
    /// the answer of the internal API is reshaped (`run::output`)
    #[serde(default)]
    pub output: bool,
    /// JSON Schema of the input
    pub schema: Value,
    pub response: Option<Value>,
    #[serde(deserialize_with = "ordered")]
    pub input: Vec<(String, Check)>,
    /// rule over the whole input
    pub rule: Option<String>,
    /// own code (`run::handle`) instead of a call to the internal API
    #[serde(default)]
    pub handler: bool,
    /// where the call goes; missing with `handler` and where it depends on the input (`run::target`)
    pub target: Option<Target>,
}

/// Call to the internal API; texts with `{name}` are filled from the input
#[derive(Deserialize, Debug, PartialEq, Clone)]
pub struct Target {
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub query: Map<String, Value>,
    pub body: Option<Value>,
}

/// A JSON object as a list in its own order
pub fn ordered<'de, D: Deserializer<'de>, T: DeserializeOwned>(d: D) -> Result<Vec<(String, T)>, D::Error> {
    let m = Map::<String, Value>::deserialize(d)?;
    m.into_iter().map(|(k, v)| serde_json::from_value(v).map(|v| (k, v)).map_err(D::Error::custom)).collect()
}

pub static CATALOG: LazyLock<Catalog> =
    LazyLock::new(|| serde_json::from_str(include_str!("operations.json")).expect("operations.json is checked in and tested"));

/// Fixed paths before paths with parameters (`/tasks/people` before `/tasks/{id}`)
static BY_PARAMS: LazyLock<Vec<&'static Operation>> = LazyLock::new(|| {
    let mut ops: Vec<&Operation> = CATALOG.operations.iter().collect();
    ops.sort_by_key(|o| o.params().count());
    ops
});

fn param(segment: &str) -> Option<&str> {
    segment.strip_prefix('{')?.strip_suffix('}')
}

impl Operation {
    pub fn params(&self) -> impl Iterator<Item = &str> {
        self.path.split('/').filter_map(param)
    }

    pub fn reads(&self) -> bool {
        self.method == "GET"
    }

    /// Values of the path parameters if `path` (still percent-encoded) belongs to this operation
    fn matches(&self, path: &str) -> Option<Vec<(&str, String)>> {
        let mut out = Vec::new();
        let mut given = path.split('/');
        for want in self.path.split('/') {
            let have = given.next()?;
            match param(want) {
                Some(name) if !have.is_empty() => out.push((name, percent_decode_str(have).decode_utf8_lossy().into_owned())),
                None if want == have => {}
                _ => return None,
            }
        }
        given.next().is_none().then_some(out)
    }
}

pub fn by_name(name: &str) -> Option<&'static Operation> {
    CATALOG.operations.iter().find(|o| o.name == name)
}

/// Operation for a request to `/api/v1…`, with its path parameters
pub fn find(method: &str, path: &str) -> Option<(&'static Operation, Vec<(&'static str, String)>)> {
    BY_PARAMS.iter().filter(|o| o.method == method).find_map(|o| o.matches(path).map(|p| (*o, p)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_paths_before_parameters() {
        let name = |m: &str, p: &str| find(m, p).map(|(o, p)| (o.name.as_str(), p));
        assert_eq!(name("GET", "/tasks/people"), Some(("list_task_people", vec![])));
        assert_eq!(name("GET", "/tasks/12"), Some(("get_task", vec![("id", "12".into())])));
        assert_eq!(name("GET", "/vacation/holidays/a%2Fb"), None);
        assert_eq!(name("DELETE", "/vacation/holidays/a%2Fb"), Some(("delete_holiday", vec![("date", "a/b".into())])));
        assert_eq!(name("PATCH", "/tasks/12/"), None);
        assert_eq!(name("GET", "/tasks//"), None);
        assert_eq!(name("GET", "/nothing"), None);
    }
}
