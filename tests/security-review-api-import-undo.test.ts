// From the security review before the code became public:
// taking back an import must not delete what was entered about imported people afterwards.
import { describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

describe('review api: undo of an import', () => {
  it('is refused once something was filed for an imported person (personnel document, vacation entitlement)', async () => {
    const t = await setup();
    const board = await t.as('vorstand@test.local');
    const r = await board.post('/import', {
      kind: 'team',
      headers: ['Vorname', 'Nachname', 'E-Mail', 'Rolle'],
      rows: [['Jana', 'Muster', 'jana@team.example', 'Erzieherin']],
      mapping: ['person.firstName', 'person.lastName', 'person.email', 'person.role'],
      createGroups: true,
    });
    expect(r.status).toBe(201);
    const users = (await (await board.get('/users')).json()) as Array<{ id: number; email: string }>;
    const jana = users.find((u) => u.email === 'jana@team.example')!;

    // entered by hand afterwards: not from the file
    const f = await (await board.upload('Vertrag.pdf', '%PDF-1.4 made up', 'application/pdf')).json();
    const doc = await board.post('/documents', { title: 'Arbeitsvertrag Jana', audience: [], fileId: f.id, personId: jana.id, typeKey: 'arbeitsvertrag' });
    expect(doc.status).toBe(201);
    const docId = (await doc.json()).id as number;
    expect((await board.put(`/vacation/entitlements/${jana.id}/2027`, { days: 30 })).status).toBe(200);

    const [batch] = (await (await board.get('/import/batches')).json()) as Array<{ id: number; canUndo: boolean }>;
    const undo = await board.del(`/import/batches/${batch!.id}`);
    expect((await board.get(`/documents/${docId}`)).status).toBe(200);
    expect(undo.status).toBe(409);
    expect(batch!.canUndo).toBe(false);
  });
});
