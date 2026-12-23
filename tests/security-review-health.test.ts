import { describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

// ADR 31: a health certificate among the documents of a child says what the health data says
describe('security review: health certificates of children', () => {
  it('need health.view in addition to families.view; other documents of the child do not', async () => {
    const t = await setup();
    const board = await t.as('vorstand@test.local');
    const anna = await t.as('anna@test.local');
    const mia = (await (await board.post('/families/children', { firstName: 'Mia', lastName: 'M', startDate: '2024-01-01' })).json()).id as number;
    const add = async (title: string, typeKey: string) => {
      const f = await (await board.upload(`${title}.pdf`, '%PDF-1.4 made up', 'application/pdf')).json();
      const res = await board.post('/documents', { title, audience: [], fileId: f.id, childId: mia, typeKey });
      expect(res.status).toBe(201);
      return { id: (await res.json()).id as number, fileId: f.id as number };
    };
    const certificate = await add('Masernschutz', 'gesundheitsnachweis');
    const contract = await add('Vertrag', 'betreuungsvertrag');
    const titles = async () => ((await (await anna.get(`/documents?childId=${mia}`)).json()) as Array<{ title: string }>).map((d) => d.title).sort();

    // the standard permissions give the team both
    expect(await titles()).toEqual(['Masernschutz', 'Vertrag']);

    const { matrix } = (await (await board.get('/settings/permissions')).json()) as { matrix: Record<string, string[]> };
    const staff = matrix.mitarbeiter!.filter((p) => p !== 'health.view' && p !== 'health.manage');
    expect((await board.put('/settings/permissions', { matrix: { ...matrix, mitarbeiter: staff } })).status).toBe(200);

    expect(await titles()).toEqual(['Vertrag']);
    expect((await anna.get(`/documents/${certificate.id}`)).status).toBe(404);
    expect((await anna.get(`/files/${certificate.fileId}`)).status).toBe(404);
    expect((await anna.get(`/documents/${contract.id}`)).status).toBe(200);
    expect((await board.get(`/documents/${certificate.id}`)).status).toBe(200);
  });
});
