import type { ApiType } from './api-contract.gen';
import { hc, type InferResponseType } from 'hono/client';

export const api = hc<ApiType>('/api');

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Awaits the response; on errors throws an ApiError with the server's message. */
export async function call<T extends Response>(req: Promise<T>) {
  const res = await req;
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(body?.error ?? `Fehler ${res.status}`, res.status);
  }
  if (res.status === 204) return undefined as never;
  return (await res.json()) as Exclude<Awaited<ReturnType<T['json']>>, { error: string } | { success: false }>;
}

export type Me = InferResponseType<typeof api.auth.me.$get, 200>;
export type User = InferResponseType<typeof api.users.$get, 200>[number];
export type Role = InferResponseType<typeof api.roles.$get, 200>[number];
export type LeaveRequest = InferResponseType<typeof api.vacation.requests.$get, 200>[number];
export type Balance = InferResponseType<typeof api.vacation.balance.$get, 200>;
export type Closure = InferResponseType<typeof api.vacation.closures.$get, 200>[number];
export type Holiday = InferResponseType<typeof api.vacation.holidays.$get, 200>[number];
export type StaffMember = InferResponseType<typeof api.vacation.staff.$get, 200>[number];
export type CalendarEntry = InferResponseType<typeof api.vacation.calendar.$get, 200>[number];
export type RosterWeek = InferResponseType<(typeof api.roster.week)[':weekStart']['$get'], 200>;
export type RosterShift = RosterWeek['shifts'][number];
export type RosterAbsence = RosterWeek['absences'][number];
export type RosterTemplate = InferResponseType<typeof api.roster.template.$get, 200>;
export type Member = InferResponseType<typeof api.members.$get, 200>[number];
export type Guardian = InferResponseType<typeof api.families.guardians.$get, 200>[number];
export type Child = InferResponseType<typeof api.families.children.$get, 200>[number];
export type ChildDetail = InferResponseType<(typeof api.families.children)[':id']['$get'], 200>;
export type Person = InferResponseType<(typeof api.people)[':id']['$get'], 200>;
export type PersonHit = InferResponseType<typeof api.people.$get, 200>[number];
export type NewPerson = NonNullable<Parameters<typeof api.members.$post>[0]['json']['person']>;
export type Group = InferResponseType<typeof api.groups.$get, 200>[number];
export type KitaProfile = InferResponseType<typeof api.kita.$get, 200>;
export type DayList = InferResponseType<typeof api.attendance.day.$get, 200>;
export type DayChild = DayList['children'][number];
export type Report = InferResponseType<typeof api.attendance.reports.$get, 200>[number];
export type MyChild = InferResponseType<(typeof api.attendance)['my-children']['$get'], 200>[number];
export type CalendarItem = InferResponseType<typeof api.calendar.$get, 200>[number];
export type EventDetail = InferResponseType<(typeof api.events)[':id']['$get'], 200>;
export type Inbox = InferResponseType<typeof api.notifications.$get, 200>;
export type Notification = Inbox['items'][number];
export type AttentionItem = InferResponseType<typeof api.attention.$get, 200>[number];
export type NotificationPref = InferResponseType<typeof api.notifications.preferences.$get, 200>[number];
export type CommentThread = InferResponseType<(typeof api.subjects)[':id']['comments']['$get'], 200>;
export type Comment = CommentThread['comments'][number];
export type AuditEntry = InferResponseType<typeof api.audit.$get, 200>[number];
export type AudienceRule = NonNullable<EventDetail['audience']>[number];
export type Household = InferResponseType<typeof api.families.households.$get, 200>[number];
export type DutySlot = InferResponseType<typeof api.duties.slots.$get, 200>[number];
export type DutyOverview = InferResponseType<typeof api.duties.overview.$get, 200>;
export type DutyType = InferResponseType<typeof api.duties.types.$get, 200>[number];
export type DutySeries = InferResponseType<typeof api.duties.series.$get, 200>[number];
export type DutyAccounts = InferResponseType<typeof api.duties.accounts.$get, 200>;
export type DutyAccount = DutyAccounts['accounts'][number];
export type DutyAccountDetail = InferResponseType<(typeof api.duties.accounts)[':id']['$get'], 200>;
export type DutyProposal = InferResponseType<typeof api.duties.distribute.$post, 200>['proposals'][number];
export type OwnChild = InferResponseType<typeof api.my.children.$get, 200>[number];
export type OwnProfile = InferResponseType<typeof api.my.profile.$get, 200>;
export type CalendarFeed = InferResponseType<typeof api.calendar.feed.$get, 200>;
export type ChangeRequest = InferResponseType<typeof api.families['change-requests']['$get'], 200>[number];
export type Announcement = InferResponseType<typeof api.announcements.$get, 200>[number];
export type AnnouncementDetail = InferResponseType<(typeof api.announcements)[':id']['$get'], 200>;
export type TaskItem = InferResponseType<typeof api.tasks.$get, 200>[number];
export type Project = InferResponseType<typeof api.projects.$get, 200>[number];
export type DocFolder = InferResponseType<typeof api.documents.folders.$get, 200>[number];
export type DocItem = InferResponseType<typeof api.documents.$get, 200>[number];
export type AdmissionForm = InferResponseType<typeof api.admissions.public.form.$get, 200>;
export type ApplicantStatus = InferResponseType<(typeof api.admissions.public.status)[':token']['$get'], 200>;
export type ApplicationItem = InferResponseType<typeof api.admissions.$get, 200>[number];
export type ApplicationDetail = InferResponseType<(typeof api.admissions)[':id']['$get'], 200>;
export type PlacePlanning = InferResponseType<typeof api.admissions.places.$get, 200>;
