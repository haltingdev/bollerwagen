import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, call } from '../api';

export type Onboarding = Awaited<ReturnType<typeof fetchOnboarding>>;

const fetchOnboarding = () => call(api.onboarding.$get());

/**
 * Onboarding state: `flags` = what the person has seen (`tour.welcome`, `area.<name>`),
 * `checklist` = getting-started list of the kita (only for those who set it up, otherwise null).
 */
export function useOnboarding() {
  return useQuery({ queryKey: ['onboarding'], queryFn: fetchOnboarding, staleTime: 60_000 });
}

export function useOnboardingActions() {
  const qc = useQueryClient();
  const onSuccess = (data: Onboarding) => qc.setQueryData(['onboarding'], data);
  return {
    /** mark something as seen (or take it back) */
    setFlag: useMutation({ mutationFn: ({ key, on }: { key: string; on: boolean }) => call(api.onboarding.flags[':key'].$put({ param: { key }, json: { on } })), onSuccess }),
    /** show the tour and all area intros again */
    reset: useMutation({ mutationFn: () => call(api.onboarding.flags.$delete()), onSuccess }),
    /** hide/show the kita's checklist, mark the areas as reviewed */
    updateChecklist: useMutation({
      mutationFn: (patch: { hidden?: boolean; modulesReviewed?: boolean; wizardStep?: WizardStep; wizardDone?: boolean }) => call(api.onboarding.checklist.$patch({ json: patch })),
      onSuccess,
    }),
  };
}

/** Steps of the setup wizard (the same as on the server) */
export const WIZARD_STEPS = ['profile', 'modules', 'groups', 'rights', 'people', 'invites', 'finish'] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];
