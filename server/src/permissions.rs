//! Permissions from roles and settings (ADR 2). The order counts: `/api/auth/me` lists them like this.

use serde_json::Value;

/// (permission, area) in the same order as in `shared/src/permissions.ts`
const PERMISSIONS: &[(&str, Option<&str>)] = &[
    ("users.manage", None),
    ("settings.manage", None),
    ("vacation.request", Some("urlaub")),
    ("vacation.calendar", Some("urlaub")),
    ("vacation.viewAll", Some("urlaub")),
    ("vacation.decide", Some("urlaub")),
    ("vacation.manage", Some("urlaub")),
    ("roster.view", Some("dienstplan")),
    ("roster.edit", Some("dienstplan")),
    ("members.manage", Some("mitglieder")),
    ("families.view", None),
    ("families.manage", None),
    ("groups.manage", None),
    ("attendance.view", Some("anwesenheit")),
    ("attendance.record", Some("anwesenheit")),
    ("attendance.report", Some("anwesenheit")),
    ("calendar.view", None),
    ("events.create", Some("termine")),
    ("events.manage", Some("termine")),
    ("children.own", None),
    ("duties.view", Some("elterndienste")),
    ("duties.manage", Some("elterndienste")),
    ("announcements.view", Some("mitteilungen")),
    ("announcements.create", Some("mitteilungen")),
    ("announcements.send", Some("mitteilungen")),
    ("tasks.create", Some("aufgaben")),
    ("tasks.manage", Some("aufgaben")),
    ("purchases.approve", Some("aufgaben")),
    ("documents.view", Some("dokumente")),
    ("documents.upload", Some("dokumente")),
    ("documents.manage", Some("dokumente")),
    ("documents.personnel", Some("dokumente")),
    ("wiki.view", Some("wiki")),
    ("wiki.edit", Some("wiki")),
    ("wiki.manage", Some("wiki")),
    ("admissions.manage", Some("akquise")),
    ("hiring.manage", Some("personal")),
    ("planning.view", Some("planung")),
    ("reviews.manage", Some("gespraeche")),
    ("reviews.own", Some("gespraeche")),
    ("comments.moderate", None),
    ("audit.view", None),
    ("import.run", None),
    ("data.export", None),
    ("health.view", None),
    ("health.manage", None),
];

/// The settings that count for permissions
#[derive(Default)]
pub struct Settings {
    pub leitung_decides_vacation: bool,
    pub roster_visible_to_guardians: bool,
    pub modules_off: Vec<String>,
    /// matrix of role → permissions; a role that is missing follows the default rules
    pub role_permissions: Option<serde_json::Map<String, Value>>,
}

impl Settings {
    /// from the settings document (`settings::get`)
    pub fn from_doc(doc: &serde_json::Map<String, Value>) -> Self {
        Self::from_rows(doc.iter().map(|(k, v)| (k.clone(), v.to_string())))
    }

    /// from the rows of `app_settings` (values as JSON)
    pub fn from_rows(rows: impl IntoIterator<Item = (String, String)>) -> Self {
        let mut s = Settings::default();
        for (key, value) in rows {
            let Ok(v) = serde_json::from_str::<Value>(&value) else { continue };
            match key.as_str() {
                "leitungDecidesVacation" => s.leitung_decides_vacation = v.as_bool().unwrap_or(false),
                "rosterVisibleToGuardians" => s.roster_visible_to_guardians = v.as_bool().unwrap_or(false),
                "modulesOff" => {
                    s.modules_off =
                        v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
                }
                "rolePermissions" => s.role_permissions = v.as_object().cloned(),
                _ => {}
            }
        }
        s
    }
}

/// A set that keeps the order of insertion
struct Ordered(Vec<&'static str>);
impl Ordered {
    fn add(&mut self, p: &'static str) -> &mut Self {
        if !self.0.contains(&p) {
            self.0.push(p);
        }
        self
    }
}

fn known(p: &str) -> Option<&'static str> {
    PERMISSIONS.iter().find(|(k, _)| *k == p).map(|(k, _)| *k)
}

fn module_of(p: &str) -> Option<&'static str> {
    PERMISSIONS.iter().find(|(k, _)| *k == p).and_then(|(_, m)| *m)
}

/// all permissions in their order
pub fn all() -> impl Iterator<Item = &'static str> {
    PERMISSIONS.iter().map(|(k, _)| *k)
}

pub fn is_known(p: &str) -> bool {
    known(p).is_some()
}

/// Areas that can be switched off: (key, name, description). People, roles, profile of the kita, groups, children and
/// families are the core and always on.
pub const MODULES: &[(&str, &str, &str)] = &[
    ("urlaub", "Urlaub", "Urlaubsanträge, Urlaubskonten, Schließzeiten, Teamkalender"),
    ("dienstplan", "Dienstplan", "Dienstplan und Vorlage für das Team"),
    ("anwesenheit", "Anwesenheit & Meldungen", "Tagesliste, Abwesenheits- und Abholmeldungen der Familien"),
    ("mitglieder", "Vereinsmitglieder", "Mitglieder des Trägervereins"),
    ("termine", "Termine", "Termine und Ausflüge im Kalender"),
    ("elterndienste", "Familiendienste", "Dienste, Tausch, Pflichtstunden; Anrechnung von Aufgaben"),
    ("aufgaben", "Projekte & Aufgaben", "Aufgaben-Board, Projekte, Anschaffungen"),
    ("dokumente", "Dokumente", "Ordner und Dokumente mit Versionen"),
    ("wiki", "Wiki", "Gemeinsames Wissen: Abläufe, Checklisten, Einarbeitung"),
    ("mitteilungen", "Mitteilungen", "Ankündigungen, Lesebestätigungen, Umfragen"),
    ("akquise", "Platzvergabe", "Bewerbungsformular, Bewerbungen, Hospitationen, Platzplanung"),
    ("planung", "Belegung & Personal", "Belegungsvorschau, Personalbedarf nach Betreuungsschlüssel, Szenarien"),
    ("personal", "Personalgewinnung", "Stellen ausschreiben, Bewerbungen von Fachkräften, Gespräche, Einstellung"),
    ("gespraeche", "Mitarbeitergespräche", "Feedback an das Team, optional mit Fragebögen (360 Grad)"),
];

pub fn module_label(key: &str) -> &'static str {
    MODULES.iter().find(|m| m.0 == key).map_or("", |m| m.1)
}

/// Label of a permission
pub fn label(p: &str) -> Option<&'static str> {
    Some(match p {
        "users.manage" => "Nutzer und Rollen verwalten",
        "settings.manage" => "Kita-Einstellungen und Rechte ändern",
        "families.view" => "Kinder und Erziehungsberechtigte sehen",
        "families.manage" => "Kinder und Erziehungsberechtigte pflegen",
        "groups.manage" => "Gruppen verwalten",
        "children.own" => "Eigene Kinder: Übersicht, Einverständniserklärungen",
        "calendar.view" => "Kalender sehen",
        "comments.moderate" => "Fremde Kommentare entfernen",
        "audit.view" => "Änderungsprotokoll einsehen",
        "import.run" => "Daten importieren (CSV/Excel)",
        "data.export" => "Alle Daten exportieren (mit Dateien und Gesundheitsdaten)",
        "health.view" => "Gesundheitsangaben (Allergien, Hinweise) sehen",
        "health.manage" => "Gesundheitsangaben ändern und löschen",
        "vacation.request" => "Eigenen Urlaub beantragen",
        "vacation.calendar" => "Teamkalender sehen",
        "vacation.viewAll" => "Alle Anträge und Urlaubskonten sehen",
        "vacation.decide" => "Urlaub genehmigen und eintragen",
        "vacation.manage" => "Ansprüche, Arbeitstage, Schließzeiten pflegen",
        "roster.view" => "Dienstplan sehen",
        "roster.edit" => "Dienstplan bearbeiten und veröffentlichen",
        "attendance.view" => "Tagesliste und Meldungen sehen",
        "attendance.record" => "Anwesenheit abhaken, Meldungen bestätigen",
        "attendance.report" => "Meldungen abgeben (abwesend, später …)",
        "members.manage" => "Vereinsmitglieder verwalten",
        "events.create" => "Termine für eigene Gruppen anlegen",
        "events.manage" => "Alle Termine verwalten",
        "duties.view" => "Dienste sehen und sich eintragen",
        "duties.manage" => "Dienste planen, Pflichtstunden verwalten",
        "tasks.create" => "Aufgaben anlegen und mithelfen",
        "tasks.manage" => "Alle Aufgaben und Projekte verwalten",
        "purchases.approve" => "Anschaffungen freigeben",
        "documents.view" => "Dokumente lesen",
        "documents.upload" => "Dokumente hochladen",
        "documents.manage" => "Ordner und Dokumente verwalten",
        "documents.personnel" => "Personalunterlagen (Dokumente zu Personen) verwalten",
        "wiki.view" => "Wiki lesen",
        "wiki.edit" => "Wiki-Seiten bearbeiten",
        "wiki.manage" => "Wiki-Struktur und Rechte verwalten",
        "announcements.view" => "Mitteilungen lesen, abstimmen",
        "announcements.create" => "Mitteilungen an eigene Gruppen",
        "announcements.send" => "Mitteilungen an alle",
        "admissions.manage" => "Bewerbungen bearbeiten",
        "hiring.manage" => "Stellen und Bewerbungen von Fachkräften bearbeiten",
        "planning.view" => "Belegung und Personalbedarf planen",
        "reviews.manage" => "Mitarbeitergespräche führen, Antworten sehen",
        "reviews.own" => "Eigenes Feedback sehen",
        _ => return None,
    })
}

pub fn module(p: &str) -> Option<&'static str> {
    module_of(p)
}

/// The board always keeps user management, settings and data export
pub fn locked(role: &str) -> &'static [&'static str] {
    if role == "vorstand" { &["users.manage", "settings.manage", "data.export"] } else { &[] }
}

pub fn permissions_for(roles: &[String], settings: &Settings) -> Vec<&'static str> {
    let mut p = Ordered(Vec::new());
    for role in roles {
        let configured = settings.role_permissions.as_ref().and_then(|m| m.get(role)).and_then(|v| v.as_array());
        match configured {
            Some(list) => {
                for perm in list.iter().filter_map(|v| v.as_str()).filter_map(known) {
                    p.add(perm);
                }
            }
            None => {
                for perm in default_permissions(std::slice::from_ref(role), settings) {
                    p.add(perm);
                }
            }
        }
        for perm in locked(role) {
            p.add(perm);
        }
    }
    p.0.into_iter().filter(|perm| module_of(perm).is_none_or(|m| !settings.modules_off.iter().any(|o| o == m))).collect()
}

/// The default rules
pub fn default_permissions(roles: &[String], settings: &Settings) -> Vec<&'static str> {
    let has = |r: &[&str]| r.iter().any(|x| roles.iter().any(|y| y == x));
    let any = !roles.is_empty();
    let mut p = Ordered(Vec::new());

    if has(&["admin", "vorstand"]) {
        p.add("users.manage");
    }
    if has(&["admin", "vorstand"]) {
        p.add("settings.manage").add("vacation.manage").add("vacation.viewAll");
    }
    if has(&["mitarbeiter"]) {
        p.add("vacation.request");
    }
    if has(&["mitarbeiter", "leitung", "vorstand", "admin"]) {
        p.add("vacation.calendar");
    }
    if has(&["vorstand"]) || (has(&["leitung"]) && settings.leitung_decides_vacation) {
        p.add("vacation.decide").add("vacation.viewAll");
    }

    if has(&["leitung", "vorstand"]) {
        p.add("roster.edit");
    }
    if has(&["mitarbeiter", "leitung", "vorstand", "admin"]) || (has(&["erziehungsberechtigt"]) && settings.roster_visible_to_guardians) {
        p.add("roster.view");
    }

    if has(&["admin", "vorstand"]) {
        p.add("members.manage");
    }
    if has(&["admin", "vorstand", "leitung"]) {
        p.add("families.manage").add("families.view");
    }
    if has(&["mitarbeiter"]) {
        p.add("families.view");
    }
    if has(&["mitarbeiter", "leitung", "vorstand", "admin"]) {
        p.add("health.view");
    }
    if has(&["leitung", "vorstand", "admin"]) {
        p.add("health.manage");
    }
    if has(&["admin", "vorstand", "leitung"]) {
        p.add("groups.manage");
    }

    if has(&["mitarbeiter", "leitung", "vorstand", "admin"]) {
        p.add("attendance.view");
    }
    if has(&["mitarbeiter", "leitung"]) {
        p.add("attendance.record").add("attendance.report");
    }
    if has(&["erziehungsberechtigt"]) {
        p.add("attendance.report").add("children.own");
    }

    if any {
        p.add("calendar.view");
    }
    if has(&["mitarbeiter"]) {
        p.add("events.create");
    }
    if has(&["leitung", "vorstand"]) {
        p.add("events.manage").add("events.create");
    }

    if has(&["erziehungsberechtigt", "mitarbeiter", "leitung", "vorstand", "dienstkoordination"]) {
        p.add("duties.view");
    }
    if has(&["leitung", "vorstand", "dienstkoordination"]) {
        p.add("duties.manage").add("duties.view");
    }

    if any {
        p.add("announcements.view");
    }
    if has(&["mitarbeiter"]) {
        p.add("announcements.create");
    }
    if has(&["leitung", "vorstand"]) {
        p.add("announcements.send").add("announcements.create");
    }

    if any {
        p.add("tasks.create");
    }
    if has(&["leitung", "vorstand"]) {
        p.add("tasks.manage");
    }
    if has(&["vorstand"]) {
        p.add("purchases.approve");
    }

    if any {
        p.add("documents.view");
    }
    if has(&["mitarbeiter", "leitung", "vorstand"]) {
        p.add("documents.upload");
    }
    if has(&["leitung", "vorstand"]) {
        p.add("documents.manage");
    }
    if has(&["vorstand"]) {
        p.add("documents.personnel");
    }

    if any {
        p.add("wiki.view");
    }
    if has(&["mitarbeiter", "leitung", "vorstand", "vereinsmitglied", "admin"]) {
        p.add("wiki.edit");
    }
    if has(&["leitung", "vorstand", "admin"]) {
        p.add("wiki.manage").add("wiki.edit");
    }

    if has(&["akquise", "leitung", "vorstand"]) {
        p.add("admissions.manage");
    }
    if has(&["leitung", "vorstand"]) {
        p.add("planning.view");
    }
    if has(&["leitung", "vorstand"]) {
        p.add("hiring.manage");
    }

    if has(&["vorstand"]) {
        p.add("reviews.manage");
    }
    if has(&["mitarbeiter", "leitung"]) {
        p.add("reviews.own");
    }

    if has(&["leitung", "vorstand", "admin"]) {
        p.add("comments.moderate");
    }
    if has(&["admin", "vorstand"]) {
        p.add("audit.view");
    }
    if has(&["admin", "vorstand", "leitung"]) {
        p.add("import.run");
    }
    if has(&["admin", "vorstand"]) {
        p.add("data.export");
    }

    p.0
}
