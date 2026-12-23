import { useQuery } from '@tanstack/react-query';

/** Development only: mails from the server's development mailbox (404 in production or with SMTP). */
export interface DevMail {
  id: number;
  to: string[];
  subject: string;
  text: string;
  fromName?: string;
  sentAt: string;
}

export const useDevMails = (to?: string, enabled = true) =>
  useQuery({
    queryKey: ['dev-mails', to ?? ''],
    queryFn: async (): Promise<DevMail[] | null> => {
      const res = await fetch(`/api/dev/mails${to ? `?to=${encodeURIComponent(to)}` : ''}`);
      return res.ok ? res.json() : null;
    },
    enabled,
    retry: false,
    refetchInterval: 3000,
  });

/** Sign-in link from the mail text as a path (/login/link?token=…), independent of APP_URL */
export const loginPathFrom = (text: string) => {
  const m = text.match(/\/login\/link\?token=[\w-]+/);
  return m ? m[0] : null;
};

/** Sign-in code from the mail text ("Anmeldecode lautet: 123456") */
export const loginCodeFrom = (text: string) => text.match(/Anmeldecode lautet: (\d{6})/)?.[1] ?? null;
