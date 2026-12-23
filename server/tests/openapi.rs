//! openapi.json and the router in main.rs know the same operations. It compares the source text, which works because
//! the whole table is in one place, written as `.route("path", get(…).post(…))`.

use std::collections::BTreeSet;

use serde_json::Value;

const ROUTER: &str = include_str!("../src/main.rs");
const CONTRACT: &str = include_str!("../../openapi.json");

/// On purpose not in openapi.json, which describes what the web app uses. Ends with `/`: everything below.
const OUTSIDE: &[(&str, &str)] = &[
    ("/__test/", "only in the test server"),
    ("/dev/", "mailbox for development"),
    ("/.well-known/", "OAuth metadata, fixed by the standard"),
    ("/v1/", "public API with its own description"),
    ("/mcp", "Model Context Protocol"),
    ("/api/", "the bare prefix, answers 404"),
];

fn outside(path: &str) -> Option<&'static str> {
    OUTSIDE.iter().map(|o| o.0).find(|o| if o.ends_with('/') { path.starts_with(o) } else { path == *o })
}

/// `GET /tasks/{}`: the names of the parameters don't matter
fn operation(method: &str, path: &str) -> String {
    let parts: Vec<&str> = path.split('/').map(|p| if p.starts_with('{') { "{}" } else { p }).collect();
    format!("{} {}", method.to_uppercase(), parts.join("/"))
}

/// Path and handlers of every `.route(…)`
fn routes(source: &str) -> Vec<(&str, &str)> {
    source
        .split(".route(")
        .skip(1)
        .map(|rest| {
            let mut depth = 1;
            let end = rest.find(|c| {
                depth += match c {
                    '(' => 1,
                    ')' => -1,
                    _ => 0,
                };
                depth == 0
            });
            let call = &rest[..end.expect("closing bracket of .route(")];
            let mut parts = call.splitn(3, '"');
            assert_eq!(parts.next().map(str::trim), Some(""), "path is not a text: {call}");
            (parts.next().expect("path"), parts.next().expect("handlers"))
        })
        .collect()
}

/// Names called in the handlers, e.g. `get` and `post` in `get(tasks::list).post(tasks::create)`
fn methods(handlers: &str) -> Vec<&str> {
    let calls = handlers.split('(').map(|before| before.rsplit(|c: char| !c.is_alphanumeric() && c != '_').next().unwrap_or_default());
    calls.filter(|name| ["get", "post", "put", "patch", "delete", "any"].contains(name)).collect()
}

#[test]
fn contract_and_router_have_the_same_operations() {
    let mut router = BTreeSet::new();
    let mut used = BTreeSet::new();
    for (path, handlers) in routes(ROUTER) {
        if let Some(o) = outside(path) {
            used.insert(o);
            continue;
        }
        let methods = methods(handlers);
        assert!(!methods.is_empty(), "no method found for {path}");
        router.extend(methods.iter().map(|m| operation(m, path)));
    }
    let contract: Value = serde_json::from_str(CONTRACT).unwrap();
    let contract: BTreeSet<String> = contract["paths"]
        .as_object()
        .unwrap()
        .iter()
        .flat_map(|(path, item)| item.as_object().unwrap().keys().map(move |method| operation(method, path)))
        .collect();

    let only_router: Vec<_> = router.difference(&contract).collect();
    let only_contract: Vec<_> = contract.difference(&router).collect();
    assert!(
        only_router.is_empty() && only_contract.is_empty(),
        "only in the router (add to openapi.json, or to OUTSIDE with a reason): {only_router:#?}\nonly in openapi.json: {only_contract:#?}"
    );
    let unused: Vec<_> = OUTSIDE.iter().filter(|o| !used.contains(o.0)).collect();
    assert!(unused.is_empty(), "in OUTSIDE, but no such route: {unused:?}");
}
