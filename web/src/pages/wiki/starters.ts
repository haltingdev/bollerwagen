/** Built-in templates for new pages; every page can be offered as a template, too (settings of the page) */
export const STARTERS: { key: string; title: string; body: string }[] = [
  {
    key: 'protokoll',
    title: 'Protokoll einer Besprechung',
    body: `**Datum:**
**Dabei:**
**Protokoll:**

## Themen

### Thema 1

## Beschlüsse

-

## Aufgaben

- [ ] Wer macht was bis wann?

## Nächster Termin
`,
  },
  {
    key: 'uebergabe',
    title: 'Übergabe eines Amts',
    body: `**Amt:**
**Von:**
**An:**

## Was gehört dazu?

## Was steht übers Jahr an?

| Monat | Aufgabe |
| --- | --- |
| Januar |  |

## Zugänge und Schlüssel

Hier steht, wo etwas liegt und wer es ändern kann, aber keine Passwörter.

- [ ] Schlüssel übergeben
- [ ] Zugänge umgestellt

## Wer hilft bei Fragen?
`,
  },
];
