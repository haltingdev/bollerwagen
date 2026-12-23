//! Numbers as text for people, the German way.

/// Dots between thousands, decimal comma, at least `min` and at most `max` decimals; halves round away from zero
/// (decided on the shortest decimal form: 1.005 → 1,01)
fn format(n: f64, min: usize, max: usize) -> String {
    let text = n.abs().to_string();
    let (int, frac) = text.split_once('.').unwrap_or((&text, ""));
    let kept: String = frac.chars().chain(std::iter::repeat('0')).take(max).collect();
    let up = frac.as_bytes().get(max).is_some_and(|d| *d >= b'5');
    let digits = format!("{int}{kept}").parse::<u128>().unwrap_or(0) + u128::from(up);
    let digits = format!("{digits:0>width$}", width = max + 1);
    let (int, frac) = digits.split_at(digits.len() - max);
    let mut frac = frac.to_string();
    while frac.len() > min && frac.ends_with('0') {
        frac.pop();
    }
    let mut out = String::from(if n.is_sign_negative() { "-" } else { "" });
    for (i, c) in int.chars().enumerate() {
        if i > 0 && (int.len() - i) % 3 == 0 {
            out.push('.');
        }
        out.push(c);
    }
    if frac.is_empty() { out } else { format!("{out},{frac}") }
}

/// 1234.5 → "1.234,5"
pub fn german(n: f64) -> String {
    format(n, 0, 3)
}

/// 1234.5 → "1.234,50 €" (with a non-breaking space)
pub fn euro(n: f64) -> String {
    format!("{}\u{a0}€", format(n, 2, 2))
}

/// Halves round up, also below zero (`Math.round` in JavaScript)
pub fn js_round(n: f64) -> f64 {
    (n + 0.5).floor()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_and_rounds() {
        for (n, want) in
            [(0.0, "0"), (0.25, "0,25"), (20.0 / 60.0, "0,333"), (-100.0 / 60.0, "-1,667"), (1234.5, "1.234,5"), (1e6, "1.000.000")]
        {
            assert_eq!(german(n), want);
        }
        for (n, want) in
            [(35.0, "35,00\u{a0}€"), (1.005, "1,01\u{a0}€"), (0.0, "0,00\u{a0}€"), (999.999, "1.000,00\u{a0}€"), (32.9, "32,90\u{a0}€")]
        {
            assert_eq!(euro(n), want);
        }
        assert_eq!((js_round(-2.5), js_round(2.5)), (-2.0, 3.0));
    }
}
