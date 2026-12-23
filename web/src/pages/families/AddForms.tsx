import { useMutation } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { useState } from 'react';
import { api, call } from '../../api';
import { choicePayload, emptyPerson, PersonChooser, type PersonChoice } from '../../components/people';
import { CardHeader, ErrorText } from '../../components/ui';
import { ChildFields, childPayload, emptyChild } from './ChildForm';
import { RELATIONS, useAddGuardian, useChildren, useInvalidateFamilies } from './queries';

/** Create a child; then go on to the child to link guardians */
export function AddChild({ onDone }: { onDone: () => void }) {
  const invalidate = useInvalidateFamilies();
  const navigate = useNavigate();
  const [value, setValue] = useState(emptyChild());
  const add = useMutation({
    mutationFn: () => call(api.families.children.$post({ json: childPayload(value, false) })),
    onSuccess: (child) => {
      invalidate();
      navigate({ to: '/kinder/$id', params: { id: String(child.id) } });
    },
  });
  return (
    <form
      className="card mb-6 border-brand-200"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate();
      }}
    >
      <CardHeader title="Kind hinzufügen" description="Danach kannst du Erziehungsberechtigte zuordnen.">
        <button type="button" className="btn-ghost size-8 px-0" onClick={onDone} aria-label="Schließen">
          <X className="size-4" />
        </button>
      </CardHeader>
      <ChildFields value={value} onChange={setValue} healthConsentGranted={false} />
      <div className="mt-5 flex gap-2">
        <button className="btn-primary" disabled={add.isPending}>
          Anlegen
        </button>
        <button type="button" className="btn-secondary" onClick={onDone}>
          Abbrechen
        </button>
      </div>
      <ErrorText error={add.error} />
    </form>
  );
}

/** Create guardians or pick existing people, optionally linking them to a child at once */
export function AddGuardian({ onDone }: { onDone: () => void }) {
  const add = useAddGuardian();
  const children = useChildren();
  const [who, setWho] = useState<PersonChoice>({ person: emptyPerson() });
  const [childId, setChildId] = useState('');
  const [relation, setRelation] = useState('');
  const payload = choicePayload(who);
  return (
    <form
      className="card mb-6 border-brand-200"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate(
          {
            ...payload!,
            ...(childId ? { childId: Number(childId), relation } : {}),
          },
          { onSuccess: onDone },
        );
      }}
    >
      <CardHeader title="Erziehungsberechtigte hinzufügen">
        <button type="button" className="btn-ghost size-8 px-0" onClick={onDone} aria-label="Schließen">
          <X className="size-4" />
        </button>
      </CardHeader>
      <PersonChooser value={who} onChange={setWho} />
      <div className="mt-5 grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="ga-child">
            Kind (optional)
          </label>
          <select id="ga-child" className="input" value={childId} onChange={(e) => setChildId(e.target.value)}>
            <option value="">– später zuordnen –</option>
            {children.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.firstName} {c.lastName}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="ga-rel">
            Beziehung
          </label>
          <input id="ga-rel" className="input" list="ga-relations" value={relation} disabled={!childId} onChange={(e) => setRelation(e.target.value)} placeholder="z. B. Mutter" />
          <datalist id="ga-relations">
            {RELATIONS.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
        </div>
      </div>
      <div className="mt-5 flex gap-2">
        <button className="btn-primary" disabled={add.isPending || !payload}>
          Hinzufügen
        </button>
        <button type="button" className="btn-secondary" onClick={onDone}>
          Abbrechen
        </button>
      </div>
      <ErrorText error={add.error} />
    </form>
  );
}
