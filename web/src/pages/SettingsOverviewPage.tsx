import { Link } from '@tanstack/react-router';
import { PageHeader } from '../components/ui';
import { useUser } from '../lib/auth';
import { useKitaSettings } from '../lib/kita';
import { settingsFor } from '../nav';

/** Overview of all settings (gear in the header): per area the pages the user may open */
export function SettingsOverviewPage() {
  const user = useUser();
  const settings = useKitaSettings();
  const areas = settingsFor(user, settings.data);
  return (
    <>
      <PageHeader title="Einstellungen" />
      <div className="space-y-12">
        {areas.map((a) => (
          <section key={a.label}>
            <h2 className="mb-5 text-lg font-semibold text-slate-900">{a.label}</h2>
            <div className="grid gap-x-8 gap-y-7 sm:grid-cols-2 lg:grid-cols-3">
              {a.items.map((i) => (
                <Link key={i.to} to={i.to} className="group flex items-start gap-4">
                  <span className="icon-chip tone-neutral shrink-0">
                    <i.icon className="size-[18px]" />
                  </span>
                  <span className="min-w-0">
                    <span className="block font-semibold text-brand-700 group-hover:underline">{i.label}</span>
                    <span className="mt-0.5 block text-sm text-slate-500">{i.description}</span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
