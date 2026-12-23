//! HTML version of the mails, made from the text. Plain, for mail programs: a table, inline styles, no external images
//! or fonts. Links into the app become clickable, and one alone in a paragraph becomes a button. Other addresses stay
//! plain text: the texts carry what people typed (comments, names in forms), and a mail from the kita must not lend
//! its button to a stranger's site (ADR 19). The footer comes from the profile of the kita and may link anywhere.

/// The first `max` UTF-16 units; an emoji (two units) is never cut in half
pub fn cut(text: &str, max: usize) -> &str {
    let mut units = 0;
    let end = text.char_indices().find(|(_, c)| {
        units += c.len_utf16();
        units > max
    });
    end.map_or(text, |(at, _)| &text[..at])
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// `/https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g`: punctuation at the end is not part of the link.
/// Returns (start, end) in bytes.
fn find_urls(line: &str) -> Vec<(usize, usize)> {
    let stop = |c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"');
    let trailing = |c: char| matches!(c, '.' | ',' | ';' | ':' | '!' | '?' | ')' | ']');
    let mut out = Vec::new();
    let mut i = 0;
    while i < line.len() {
        let rest = &line[i..];
        let scheme = if rest.starts_with("https://") {
            8
        } else if rest.starts_with("http://") {
            7
        } else {
            i += rest.chars().next().map_or(1, char::len_utf8);
            continue;
        };
        let body_start = i + scheme;
        let run = line[body_start..].find(stop).map_or(line.len(), |n| body_start + n);
        let mut end = run;
        while end > body_start {
            let c = line[..end].chars().next_back().expect("not empty");
            if trailing(c) {
                end -= c.len_utf8();
            } else {
                break;
            }
        }
        // at least two characters after the scheme (`[^…]+` and the last one)
        if line[body_start..end].chars().count() >= 2 {
            out.push((i, end));
            i = end;
        } else {
            i += 1;
        }
    }
    out
}

/// Which links become clickable
#[derive(Clone, Copy)]
enum Links<'a> {
    All,
    /// only those into the app at this address
    Own(&'a str),
}

impl Links<'_> {
    fn allows(self, url: &str) -> bool {
        match self {
            Links::All => true,
            Links::Own(app) => {
                let app = app.trim_end_matches('/');
                // the address itself or a path below it, not `https://app.example.evil.example`
                !app.is_empty() && url.strip_prefix(app).is_some_and(|rest| rest.is_empty() || rest.starts_with(['/', '?', '#']))
            }
        }
    }
}

/// Text of a line with clickable links (escaped)
fn inline(line: &str, links: Links) -> String {
    let mut out = String::new();
    let mut last = 0;
    for (a, b) in find_urls(line).into_iter().filter(|(a, b)| links.allows(&line[*a..*b])) {
        out += &escape(&line[last..a]);
        let url = escape(&line[a..b]);
        out += &format!("<a href=\"{url}\" style=\"color:#1d6b57;\">{url}</a>");
        last = b;
    }
    out + &escape(&line[last..])
}

fn paragraph(p: &str, links: Links) -> String {
    let lone = p.trim();
    let first = find_urls(lone).first().copied();
    if first == Some((0, lone.len())) && !lone.chars().any(char::is_whitespace) && links.allows(lone) {
        let href = escape(lone);
        return format!(
            "<p style=\"margin:0 0 16px;\"><a href=\"{href}\" style=\"display:inline-block;background:#1d6b57;color:#ffffff;text-decoration:none;font-weight:600;padding:10px 18px;border-radius:6px;\">Öffnen</a></p>\n<p style=\"margin:0 0 16px;font-size:12px;color:#64748b;word-break:break-all;\">{}</p>",
            inline(lone, links)
        );
    }
    format!("<p style=\"margin:0 0 16px;\">{}</p>", p.split('\n').map(|l| inline(l, links)).collect::<Vec<_>>().join("<br>"))
}

/// Splits at `/\n\s*\n/`: the separator reaches to the last line break in a run of white space
fn paragraphs(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut i = 0;
    let bytes: Vec<(usize, char)> = text.char_indices().collect();
    while i < bytes.len() {
        if bytes[i].1 == '\n' {
            let mut j = i + 1;
            let mut last_nl = None;
            while j < bytes.len() && bytes[j].1.is_whitespace() {
                if bytes[j].1 == '\n' {
                    last_nl = Some(j);
                }
                j += 1;
            }
            if let Some(n) = last_nl {
                out.push(&text[start..bytes[i].0]);
                start = bytes[n].0 + 1;
                i = n + 1;
                continue;
            }
        }
        i += 1;
    }
    out.push(&text[start..]);
    out
}

/// `app_url`: where the app is reached; only links to it become clickable in the text
pub fn render(title: &str, text: &str, footer: &[String], app_url: &str) -> String {
    let links = Links::Own(app_url);
    let squashed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let preview = escape(cut(&squashed, 140));
    let body = paragraphs(text.trim()).into_iter().map(|p| paragraph(p, links)).collect::<Vec<_>>().join("\n");
    let footer = footer.iter().map(|l| inline(l, Links::All)).collect::<Vec<_>>().join("<br>");
    let title = escape(title);
    let font = "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
    format!(
        r#"<!doctype html>
<html lang="de">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>{title}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">{preview}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border:1px solid #e2e8f0;border-radius:8px;">
<tr><td style="padding:20px 28px 0;{font}font-size:13px;font-weight:600;color:#1d6b57;">{title}</td></tr>
<tr><td style="padding:16px 28px 8px;{font}font-size:15px;line-height:1.55;color:#0f172a;">
{body}
</td></tr>
<tr><td style="padding:16px 28px 22px;border-top:1px solid #e2e8f0;{font}font-size:12px;line-height:1.5;color:#64748b;">
{footer}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_links_and_buttons() {
        let html = render(
            "Kita <Sonne>",
            "Hallo <b>Lea</b> & Co,\nzweite Zeile.\n\nhttps://sonne.example/login/link?token=abc\n\nMehr unter https://sonne.example/kalender.",
            &["Kita Sonne".into()],
            "https://sonne.example/",
        );
        assert!(html.contains("Kita &lt;Sonne&gt;"));
        assert!(html.contains("Hallo &lt;b&gt;Lea&lt;/b&gt; &amp; Co,<br>zweite Zeile."));
        assert!(!html.contains("<b>Lea</b>"));
        assert!(html.contains("href=\"https://sonne.example/login/link?token=abc\" style=\"display:inline-block"));
        assert!(html.contains("<a href=\"https://sonne.example/kalender\" style=\"color:#1d6b57;\">https://sonne.example/kalender</a>."));
        assert!(html.contains("opacity:0;color:transparent;\">Hallo &lt;b&gt;Lea&lt;/b&gt; &amp; Co, zweite Zeile."));
    }

    #[test]
    fn only_links_into_the_app_are_clickable() {
        let text = "Ida schrieb:\n\nhttps://evil.example/anmeldung\n\nSiehe https://sonne.example.evil.example/x und http://sonne.example/y.\n\nhttps://sonne.example";
        let html = render("Kita", text, &["www: https://kita-sonne.example".into()], "https://sonne.example");
        assert!(html.contains("<p style=\"margin:0 0 16px;\">https://evil.example/anmeldung</p>"));
        assert!(
            !html.contains("href=\"https://evil")
                && !html.contains("href=\"https://sonne.example.evil")
                && !html.contains("href=\"http://")
        );
        assert!(html.contains("href=\"https://sonne.example\" style=\"display:inline-block"));
        assert!(html.contains("href=\"https://kita-sonne.example\""), "the footer is the kita's own");
        assert!(!render("Kita", "https://sonne.example/x", &[], "").contains("href="), "no address known: no links");
    }

    #[test]
    fn splits_paragraphs_and_finds_links() {
        assert_eq!(paragraphs("a\n\nb\n \n\n c\nd"), vec!["a", "b", " c\nd"]);
        assert_eq!(find_urls("(siehe https://x.de/a?b=1).").len(), 1);
        assert_eq!(find_urls("https://x"), vec![]);
    }
}
