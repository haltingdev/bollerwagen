/** Settings, import: children, guardians, team and members from CSV/Excel (e.g. for the new kita year) */
import { ImportFlow, ImportHistory } from '../../components/ImportFlow';
import { PageHeader, RequirePermission } from '../../components/ui';

export function ImportPage() {
  return (
    <RequirePermission perm="import.run">
      <PageHeader
        title="Import"
        description="Kinderliste, Team oder Vereinsmitglieder aus einer CSV- oder Excel-Datei übernehmen – mit Vorschau und Prüfung jeder Zeile. Ein Import lässt sich 7 Tage lang zurücknehmen, solange niemand daraus eingeladen wurde."
      />
      <div className="space-y-12">
        <ImportFlow />
        <ImportHistory />
      </div>
    </RequirePermission>
  );
}
