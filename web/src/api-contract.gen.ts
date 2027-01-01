// Generated from openapi.json (npm run contract); do not edit by hand.
import type { Hono } from 'hono';
import type { BlankEnv } from 'hono/types';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { JSONValue } from 'hono/utils/types';

export type Error = { error: string };
export type PostAnnouncementsIdAckAudience = ({ kind: "alle" } | { kind: "familie"; familyId: number } | { kind: "gruppe_familien"; groupId: number } | { kind: "gruppe_team"; groupId: number } | { kind: "person"; userId: number } | { kind: "rolle"; roleKey: string })[];
export type PostHiringApplicationsIdAppointments = { id: number; postingId: null | number; subjectId: null | number; tokenExpiresAt: null | string; status: "absage" | "angebot" | "eingegangen" | "eingestellt" | "gespraech" | "probetag" | "pruefung" | "zurueckgezogen"; source: "formular" | "mail" | "persoenlich" | "sonstiges" | "telefon"; name: string; email: string; phone: null | string; earliestStart: null | string; hoursWish: null | number; qualification: null | string; message: null | string; poolConsent: boolean; consentAt: string; createdAt: string; updatedAt: null | string; staffUserId: null | number; statusLabel: string; sourceLabel: string; posting: null | { id: number; title: string; status: "entwurf" | "geschlossen" | "offen" }; canManage: boolean; files: (PostFiles)[]; events: ({ id: number; applicationId: number; kind: "bewerber" | "mail" | "status" | "termin"; fromStatus: null | string; toStatus: null | string; note: null | string; byUserId: null | number; at: string; byName: null | string })[]; appointments: ({ id: number; applicationId: number; kind: "gespraech" | "probetag"; date: string; startTime: string; endTime: null | string; location: null | string; note: null | string; participantIds: string; status: "abgelehnt" | "abgesagt" | "bestaetigt" | "stattgefunden" | "vorgeschlagen"; applicantNote: null | string; createdBy: null | number; createdAt: string; respondedAt: null | string; text: string; participants: ({ id: number; name: string })[] })[] };
export type PostAdmissionsIdAppointments = { id: number; subjectId: null | number; tokenExpiresAt: null | string; status: "abgesagt" | "angebot" | "eingegangen" | "gesichtet" | "gespraech" | "hospitation" | "warteliste" | "zugesagt" | "zurueckgezogen"; source: "formular" | "mail" | "persoenlich" | "sonstiges" | "telefon"; childFirstName: string; childLastName: string; childBirthDate: null | string; desiredStart: string; careHours: null | number; groupWishId: null | number; contactName: string; contactEmail: string; contactPhone: null | string; secondName: null | string; secondEmail: null | string; secondPhone: null | string; street: null | string; postalCode: null | string; city: null | string; siblingInKita: boolean; association: boolean; motivation: null | string; involvement: null | string; questions: null | string; consentAt: string; createdAt: string; updatedAt: null | string; childId: null | number; statusLabel: string; sourceLabel: string; groupWish: null | { id: number; name: string; color: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet" }; events: ({ id: number; applicationId: number; kind: "familie" | "mail" | "status" | "termin"; fromStatus: null | string; toStatus: null | string; note: null | string; byUserId: null | number; at: string; byName: null | string })[]; appointments: ({ id: number; applicationId: number; kind: "gespraech" | "hospitation" | "kennenlernen"; date: string; startTime: string; endTime: null | string; groupId: null | number; location: null | string; note: null | string; status: "abgelehnt" | "abgesagt" | "bestaetigt" | "stattgefunden" | "vorgeschlagen"; familyNote: null | string; createdBy: null | number; createdAt: string; respondedAt: null | string; groupName: null | string; text: string })[] };
export type PutTasksIdAssignees = { assignees: ({ id: number; name: string; self: boolean })[]; project: null | { id: number; title: string }; group: null | { id: number; name: string; color: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet" }; purchase: null | { actualCost: null | number; approval: "abgelehnt" | "freigegeben" | "offen"; approvalNote: null | string; approvedAt: null | string; approvedBy: null | number; estimatedCost: null | number; link: null | string; purchaseStatus: "bestellt" | "gekauft" | "offen"; taskId: number }; audience: PostAnnouncementsIdAckAudience | null; audienceFromProject: boolean; createdByName: null | string; canEdit: boolean; overdue: boolean; audienceId: null | number; category: "anschaffung" | "garten" | "organisation" | "putzen" | "reparatur" | "sonstiges"; completedAt: null | string; completedBy: null | number; createdAt: string; createdBy: null | number; description: null | string; dueDate: null | string; groupId: null | number; helpWanted: boolean; id: number; priority: "hoch" | "niedrig" | "normal"; projectId: null | number; room: null | string; sortOrder: number; status: "erledigt" | "in_arbeit" | "offen"; subjectId: null | number; title: string };
export type PostDutiesAssignmentsIdConfirm = { id: number; subjectId: null | number; date: string; startTime: null | string; endTime: null | string; minutes: number; capacity: number; note: null | string; seriesId: null | number; type: { id: number; name: string; showsInRoster: boolean; countsHours: boolean }; needed: boolean; group: null | { id: number; name: string; color: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet" }; assignments: ({ id: number; familyId: number; familyName: string; userId: null | number; userName: null | string; status: "ausgefallen" | "geplant"; minutes: null | number; offered: boolean; assignedBy: null | number; confirmed: boolean })[]; mine: (number)[]; canSignUp: boolean };
export type PostReviewsIdCloseQuestionnaire = { id: number; title: string; employeeId: number; employeeName: string; with360: boolean; withSelf: boolean; status: "abgeschlossen" | "auswertung" | "fragebogen" | "freigegeben"; statusLabel: string; dueDate: null | string; meetingDate: null | string; meetingTime: null | string; location: null | string; requests: number; submitted: number; selfSubmitted: boolean; createdAt: string; feedback: null | string; feedbackSharedAt: null | string; questionnaireClosedAt: null | string; closedAt: null | string; answersDeletedAt: null | string; questions: ({ id: number; kind: "skala" | "text"; text: string; selfText: null | string })[]; respondents: ({ requestId: number; id: number; name: string; submittedAt: null | string; answers: { [key: string]: string } })[]; self: null | { requestId: number; submittedAt: null | string; answers: { [key: string]: string } } };
export type PostAnnouncementsIdAck = { id: number; subjectId: null | number; title: string; body: string; audienceId: null | number; requiresAck: boolean; pinned: boolean; allowComments: boolean; publishedAt: null | string; createdBy: null | number; createdAt: string; updatedAt: null | string; audience: PostAnnouncementsIdAckAudience | null; authorName: null | string; mine: boolean; canEdit: boolean; readAt: null | string; acknowledgedAt: null | string; hasPoll: boolean; pollOpen: boolean; poll: null | { id: number; kind: "multiple" | "single"; anonymous: boolean; closesAt: null | string; closed: boolean; showResults: "immer" | "nach_abstimmung" | "nach_ende"; myVotes: (number)[]; voters: number; resultsVisible: boolean; options: ({ id: number; label: string; count: null | number; names: (string)[] | null })[] }; stats: null | { recipients: number; read: number; acknowledged: number; people: ({ id: number; name: string; readAt: null | string; acknowledgedAt: null | string })[] } };
export type PostDocumentsIdVersions = { id: number; subjectId: null | number; folderId: null | number; title: string; description: null | string; audienceId: null | number; createdBy: null | number; createdAt: string; updatedAt: null | string; childId: null | number; personId: null | number; typeKey: null | string; guardianVisible: boolean; sensitive: boolean; audience: PostAnnouncementsIdAckAudience | null; folderName: null | string; createdByName: null | string; childName: null | string; personName: null | string; typeLabel: null | string; deleteOn: null | string; canEdit: boolean; current: null | { version: number; note: null | string; createdAt: string; createdByName: null | string; file: PostFiles }; versions: ({ id: number; version: number; note: null | string; createdAt: string; createdByName: null | string; file: PostFiles })[] };
export type DeletePlanningRuleRule = { state: null | "BB" | "BE" | "BW" | "BY" | "HB" | "HE" | "HH" | "MV" | "NI" | "NW" | "RP" | "SH" | "SL" | "SN" | "ST" | "TH"; label: string; asOf: null | string; fullTimeHours: number; scopes: ({ key: string; label: string; above: number; upTo: null | number; baseScope?: string })[]; ageBands: ({ key: string; label: string; fromMonths: number; toMonths: null | number })[]; childrenPerFte: { [key: string]: { [key: string]: null | number } }; surcharges: Surcharges; flags: ({ key: string; label: string; hint?: string })[]; leadershipChildrenPerFte: null | number; notes: (string)[]; sources: ({ label: string; url: string })[] };
export type GetAuthMePermissions = ("admissions.manage" | "announcements.create" | "announcements.send" | "announcements.view" | "attendance.record" | "attendance.report" | "attendance.view" | "audit.view" | "calendar.view" | "children.own" | "comments.moderate" | "data.export" | "documents.manage" | "documents.personnel" | "documents.upload" | "documents.view" | "duties.manage" | "duties.view" | "events.create" | "events.manage" | "families.manage" | "families.view" | "groups.manage" | "health.manage" | "health.view" | "hiring.manage" | "import.run" | "members.manage" | "planning.view" | "purchases.approve" | "reviews.manage" | "reviews.own" | "roster.edit" | "roster.view" | "settings.manage" | "tasks.create" | "tasks.manage" | "users.manage" | "vacation.calendar" | "vacation.decide" | "vacation.manage" | "vacation.request" | "vacation.viewAll" | "wiki.edit" | "wiki.manage" | "wiki.view")[];
export type Changes = ({ kind: "add_child"; id: string; label: string; birthDate: string; from: string; to?: null | string; scope: string; flags?: (string)[]; groupId?: null | number } | { kind: "add_staff"; id: string; label: string; weeklyHours: number; category: "leitung" | "paedagogisch"; sharePct?: number; from: string; to?: null | string; groupId?: null | number } | { kind: "capacity"; id: string; groupId: number; from: string; capacity: null | number } | { kind: "change_child"; id: string; childId: number; from: string; scope?: null | string; groupId?: null | number; flags?: (string)[] | null } | { kind: "change_staff"; id: string; userId: number; from: string; weeklyHours: number } | { kind: "end_child"; id: string; childId: number; from: string } | { kind: "end_staff"; id: string; userId: number; from: string } | { kind: "skip_application"; id: string; applicationId: number })[];
export type PostWikiIdMove = { id: number; subjectId: null | number; parentId: null | number; title: string; body: string; version: number; createdAt: string; createdByName: null | string; updatedAt: string; updatedByName: null | string; breadcrumb: ({ id: number; title: string })[]; children: ({ id: number; title: string })[]; audience: PostAnnouncementsIdAckAudience | null; editAudience: PostAnnouncementsIdAckAudience | null; effectiveAudience: PostAnnouncementsIdAckAudience | null; effectiveEditAudience: PostAnnouncementsIdAckAudience | null; canEdit: boolean; canManage: boolean; canCreateChild: boolean; editingBy: ({ id: number; name: string })[]; linkedFrom: ({ id: number; title: string })[]; isTemplate: boolean };
export type DeleteFamiliesChildrenIdGuardiansUserId = { id: number; firstName: string; lastName: string; birthDate: null | string; startDate: null | string; endDate: null | string; careHours: null | number; notes: null | string; allergies: null | string; careNotes: null | string; voucher: null | string; integrationStatus: boolean; careScope: null | string; staffingFlags: (string)[]; createdAt: string; group: null | { id: number; name: string; color: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet" }; groupHistory: GroupHistory; guardians: ({ userId: number; name: string; email: string; relation: null | string })[] };
export type DeleteFamiliesHouseholdsIdChildrenChildId = { id: number; name: string; note: null | string; createdAt: string; members: ({ id: number; name: string; email: string; primaryContact: boolean })[]; children: Children; active: boolean };
export type PatchVacationSickId = { id: number; userId: number; userName: string; kind: "child_sick" | "sick"; startDate: string; endDate: string; comment: null | string; sickNote: boolean; needsSickNote: boolean; workdays: number; createdBy: null | number; createdAt: string };
export type PostFamiliesChangeRequestsId = ({ id: number; childId: number; requestedBy: null | number; message: string; consentKind: null | string; status: "abgelehnt" | "erledigt" | "offen"; response: null | string; handledBy: null | number; handledAt: null | string; createdAt: string; requestedByName: null | string; handledByName: null | string })[];
export type PostAdmissionsPublicStatusTokenAppointmentsId = { kitaName: string; child: string; desiredStart: string; status: "abgesagt" | "angebot" | "eingegangen" | "gesichtet" | "gespraech" | "hospitation" | "warteliste" | "zugesagt" | "zurueckgezogen"; statusLabel: string; createdAt: string; canWithdraw: boolean; offerPending: boolean; appointments: ({ id: number; text: string; kind: "gespraech" | "hospitation" | "kennenlernen"; date: string; status: "abgelehnt" | "abgesagt" | "bestaetigt" | "stattgefunden" | "vorgeschlagen"; note: null | string; canRespond: boolean })[] };
export type PostVacationRequestsIdCancel = { id: number; userId: number; startDate: string; endDate: string; startHalf: boolean; endHalf: boolean; status: "abgelehnt" | "beantragt" | "genehmigt" | "storniert"; kind: "child_sick" | "overtime_off" | "sick" | "vacation"; sickNote: boolean; comment: null | string; createdBy: null | number; decidedBy: null | number; decidedAt: null | string; decisionNote: null | string; createdAt: string; userName: string; days: number; minutes: null | number };
export type PostHiringPublicStatusTokenAppointmentsId = { kitaName: string; name: string; posting: string; status: "absage" | "angebot" | "eingegangen" | "eingestellt" | "gespraech" | "probetag" | "pruefung" | "zurueckgezogen"; statusLabel: string; createdAt: string; canWithdraw: boolean; offerPending: boolean; accepted?: boolean; appointments: ({ id: number; text: string; kind: "gespraech" | "probetag"; date: string; status: "abgelehnt" | "abgesagt" | "bestaetigt" | "stattgefunden" | "vorgeschlagen"; note: null | string; canRespond: boolean })[] };
export type GetEventsId = { groupIds: (number)[]; participantIds: (number)[]; tags: (string)[]; audience: PostAnnouncementsIdAckAudience | null; canEdit: boolean; allDay: boolean; audienceId: null | number; createdAt: string; createdBy: null | number; description: null | string; endDate: string; endTime: null | string; id: number; isPrivate: boolean; location: null | string; repeat: "monthly" | "none" | "weekly"; repeatUntil: null | string; startDate: string; startTime: null | string; subjectId: null | number; title: string };
export type PutAttendanceDayDateChildrenChildId = { id: number; firstName: string; lastName: string; birthDate: null | string; group: null | { id: number; name: string; color: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet" }; status: null | { status: "abgeholt" | "da" | "fehlt"; arrivedAt: null | string; leftAt: null | string; recordedBy: null | string }; reports: ({ id: number; childId: number; kind: "abholung" | "krank" | "sonstiges" | "spaeter"; startDate: string; endDate: string; time: null | string; pickupName: null | string; note: null | string; reportedBy: null | number; createdAt: string; updatedAt: null | string; acknowledgedBy: null | number; acknowledgedAt: null | string; cancelledAt: null | string; pickupPersonId: null | number; childName: string; reporterName: null | string; pickupBy: null | string; lateAt: null | string })[]; pickupPersons: ({ id: number; name: string; relation: null | string; phone: null | string; canPickUp: boolean; isEmergency: boolean })[] };
export type GetPlanningDetailSummary = { date: string; children: { total: number; planned: number; byAgeBand: { [key: string]: number }; byScope: { [key: string]: number } }; need: { baseFte: number; surcharges: { [key: string]: number }; totalFte: number; hours: number }; staff: { fte: number; hours: number; people: number }; diffFte: number; absence: { fte: number; diffFte: number }; leadership: { needFte: null | number; staffFte: number; people: number }; groups: ({ groupId: number; name: string; color: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet"; capacity: null | number; children: number; planned: number; free: null | number; needFte: number; staffFte: number })[]; withoutGroup: { children: number; needFte: number }; poolFte: number; problems: { noBirthDate: number; noScope: number; noRatio: number; tooYoung: number; staffWithoutHours: number } };
export type PatchMembersUserId = { id: number; name: string; email: string; active: boolean; phone: null | string; street: null | string; postalCode: null | string; city: null | string; notes: null | string; hasLogin: boolean; roles: (string)[]; isGuardian: boolean; membership: Membership; status: "aktiv" | "ausgetreten" };
export type PatchOnboardingChecklist = { flags: (string)[]; checklist: null | { hidden: boolean; completedAt: null | string; wizardStep: null | string; wizardDoneAt: null | string; steps: ({ key: "children" | "groups" | "guardians" | "modules" | "profile" | "team"; done: boolean })[] } };
export type PostFiles = { id: number; name: string; contentType: string; size: number; createdAt: string; encrypted: boolean; url: string };
export type PostHiringOnboardingUserIdItemsItemItem = { id: number; userId: number; title: string; hint: null | string; responsible: "leitung" | "person" | "team" | "vorstand"; dueDate: null | string; position: number; note: null | string; doneAt: null | string; doneBy: null | number; createdAt: string; doneByName: null | string };
export type GetFamiliesChildrenIdConsents = ({ childId: number; kind: string; label: string; hint: string; archived: boolean; granted: boolean | null; changedBy: null | string; changedAt: null | string })[];
export type GetAttendanceMyChildrenItemPickupPersonsItem = { id: number; childId: number; name: string; phone: null | string; relation: null | string; note: null | string; validUntil: null | string; canPickUp: boolean; isEmergency: boolean; createdBy: null | number; createdAt: string };
export type GetIntegrationsCatalogPermissions = ({ key: "admissions.manage" | "announcements.create" | "announcements.send" | "announcements.view" | "attendance.record" | "attendance.report" | "attendance.view" | "audit.view" | "calendar.view" | "children.own" | "comments.moderate" | "data.export" | "documents.manage" | "documents.personnel" | "documents.upload" | "documents.view" | "duties.manage" | "duties.view" | "events.create" | "events.manage" | "families.manage" | "families.view" | "groups.manage" | "health.manage" | "health.view" | "hiring.manage" | "import.run" | "members.manage" | "planning.view" | "purchases.approve" | "reviews.manage" | "reviews.own" | "roster.edit" | "roster.view" | "settings.manage" | "tasks.create" | "tasks.manage" | "users.manage" | "vacation.calendar" | "vacation.decide" | "vacation.manage" | "vacation.request" | "vacation.viewAll" | "wiki.edit" | "wiki.manage" | "wiki.view"; label: string })[];
export type PostHiringPostingsIdStatus = { closedAt: null | string; createdAt: string; createdBy: null | number; description: string; fixedTermUntil: null | string; hoursMax: null | number; hoursMin: null | number; id: number; kind: "assistenz" | "ausbildung" | "aushilfe" | "fachkraft" | "fsj_bfd" | "kueche" | "praktikum" | "sonstiges"; publishedAt: null | string; startDate: null | string; status: "entwurf" | "geschlossen" | "offen"; title: string };
export type GetSubjectsIdCommentsComments = ({ id: number; parentId: null | number; authorId: null | number; authorName: null | string; createdAt: string; editedAt: null | string; deletedAt: null | string; body: string; mine: boolean })[];
export type PatchProjectsId = { id: number; subjectId: null | number; title: string; description: null | string; status: "abgeschlossen" | "aktiv" | "archiviert"; audienceId: null | number; createdBy: null | number; createdAt: string; audience: PostAnnouncementsIdAckAudience | null; total: number; done: number; helpWanted: number; canEdit: boolean };
export type PutDutiesAccountsIdTarget = { familyId: number; familyName: string; active: boolean; target: number; targetOverridden: boolean; done: number; planned: number; corrections: number; credited: number; open: number };
export type HelloPage = { enabled: boolean; indexed: boolean; greeting: null | string; fields: { address: boolean; openingHours: boolean; phone: boolean; email: boolean; website: boolean; registerNumber: boolean }; legalNotice: null | string; privacyUrl: null | string };
export type PatchDocumentsFoldersId = { audience: PostAnnouncementsIdAckAudience | null; inherited: PostAnnouncementsIdAckAudience | null; documentCount: number; audienceId: null | number; createdAt: string; createdBy: null | number; id: number; name: string; parentId: null | number };
export type PostGroupsIdArchive = { id: number; name: string; color: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet"; ageRange: null | "elementar" | "gemischt" | "krippe"; capacity: null | number; description: null | string; sortOrder: number; archivedAt: null | string; createdAt: string };
export type GetFamiliesGuardiansItem = { id: number; name: string; email: string; active: boolean; phone: null | string; street: null | string; postalCode: null | string; city: null | string; notes: null | string; hasLogin: boolean; roles: (string)[]; isMember: boolean; sharing: { shares: boolean; blocked: boolean; blockNote: null | string; blockedAt: null | string }; children: ({ id: number; firstName: string; lastName: string; relation: null | string })[] };
export type PutAttendanceReportsId = { id: number; childId: number; kind: "abholung" | "krank" | "sonstiges" | "spaeter"; startDate: string; endDate: string; time: null | string; pickupName: null | string; note: null | string; reportedBy: null | number; createdAt: string; updatedAt: null | string; acknowledgedBy: null | number; acknowledgedAt: null | string; cancelledAt: null | string; pickupPersonId: null | number; childName: string; reporterName: null | string; pickupBy: null | string; listStartedAt: null | string };
export type GetMyProfile = { id: number; name: string; email: string; active: boolean; phone: null | string; street: null | string; postalCode: null | string; city: null | string; notes: null | string; hasLogin: boolean; roles: (string)[] };
export type GetAttendanceMyChildrenItemReports = ({ id: number; childId: number; kind: "abholung" | "krank" | "sonstiges" | "spaeter"; startDate: string; endDate: string; time: null | string; pickupName: null | string; note: null | string; reportedBy: null | number; createdAt: string; updatedAt: null | string; acknowledgedBy: null | number; acknowledgedAt: null | string; cancelledAt: null | string; pickupPersonId: null | number; childName: string; reporterName: null | string; pickupBy: null | string })[];
export type PutUsersIdRoles = { id: number; email: string; name: string; active: boolean; createdAt: string; hasLogin: boolean; roles: (string)[] };
export type LastDelivery = null | { eventType: string; createdAt: string; deliveredAt: null | string; failedAt: null | string; lastStatus: null | number; lastError: null | string; attempts: number };
export type GetHiringOnboardingTemplate = ({ title: string; hint: string; responsible: "leitung" | "person" | "team" | "vorstand"; offsetDays: number })[];
export type GetCalendar = ({ id: string; kind: "aufgabe" | "dienst" | "elterndienst" | "feiertag" | "hospitation" | "schliesszeit" | "termin" | "urlaub"; title: string; startDate: string; endDate: string; allDay: boolean; startTime?: null | string; endTime?: null | string; location?: null | string; groupIds: (number)[]; tags: (string)[]; private?: boolean; status?: string; ref?: { type: string; id: number } })[];
export type PatchPlanningScenariosId = { changes: Changes; createdAt: string; createdBy: null | number; id: number; name: string; note: null | string; updatedAt: null | string };
export type Counts = { children: number; guardiansNew: number; guardiansLinked: number; families: number; groups: number; team: number; members: number; skipped: number; errors: number };
export type PutEventsId = { title: string; isPrivate?: boolean; startDate: string; endDate?: string; allDay?: boolean; startTime?: null | string; endTime?: null | string; location?: null | string; description?: null | string; audience?: PostAnnouncementsIdAckAudience; groupIds?: (number)[]; participantIds?: (number)[]; tags?: (string)[]; repeat?: "monthly" | "none" | "weekly"; repeatUntil?: null | string };
export type PostRosterHelpersSlotIdNeeded = { slotId: number; date: string; startTime: null | string; endTime: null | string; typeName: string; groupId: null | number; capacity: number; needed: boolean; state: "angefragt" | "bestaetigt" | "eingetragen"; people: ({ name: string; confirmed: boolean })[] };
export type PutAnnouncementsId = { title: string; body: string; audience?: PostAnnouncementsIdAckAudience; requiresAck?: boolean; pinned?: boolean; allowComments?: boolean; poll?: null | { kind?: "multiple" | "single"; options: (string)[]; anonymous?: boolean; closesAt?: null | string; showResults?: "immer" | "nach_abstimmung" | "nach_ende" }; publish?: boolean };
export type GetSubjectsIdAttachmentsAttachments = ({ id: number; addedByName: null | string; mine: boolean; createdAt: string; file: PostFiles })[];
export type GetHiringPublicPostingsId = { id: number; title: string; kind: "assistenz" | "ausbildung" | "aushilfe" | "fachkraft" | "fsj_bfd" | "kueche" | "praktikum" | "sonstiges"; kindLabel: string; hoursText: string; startDate: null | string; fixedTermUntil: null | string; description: string; publishedAt: null | string };
export type PutDutiesSeriesId = { typeId: number; startTime?: null | string; endTime?: null | string; minutes?: number; capacity?: number; groupId?: null | number; note?: null | string; weekday: number; intervalWeeks?: number; validFrom: string; validTo?: null | string; skipClosed?: boolean };
export type GetIntegrationsTokensAll = ({ id: number; name: string; prefix: string; scopes: GetAuthMePermissions | null; readOnly: boolean; createdAt: string; expiresAt: null | string; lastUsedAt: null | string; owner?: string; userId?: number })[];
export type GetVacationBalance = { userId: number; year: number; entitlementSet: boolean; entitlement: number; carriedOver: number; total: number; closureDays: number; taken: number; pending: number; sickCredit: number; remaining: number; available: number };
export type Surcharges = ({ key: string; label: string; fte: number; flags?: (string)[]; scopes?: (string)[]; minShare?: { share: number; of: (string)[] }; group?: string; source?: string })[];
export type PatchDutiesTypesId = { id: number; name: string; description: null | string; defaultMinutes: number; capacity: number; showsInRoster: boolean; countsHours: boolean; archivedAt: null | string; createdAt: string };
export type GetVacationRequestsIdOverlapsPending = ({ id: number; userName: string; startDate: string; endDate: string; startHalf: boolean; endHalf: boolean; kind: "child_sick" | "overtime_off" | "sick" | "vacation"; status: "abgelehnt" | "beantragt" | "genehmigt" | "storniert" })[];
export type PatchHiringPostingsId = { title: string; kind: "assistenz" | "ausbildung" | "aushilfe" | "fachkraft" | "fsj_bfd" | "kueche" | "praktikum" | "sonstiges"; hoursMin?: null | number; hoursMax?: null | number; startDate?: null | string; fixedTermUntil?: null | string; description?: string };
export type GetDocumentsTypes = ({ key: string; label: string; scope: "kind" | "person"; retentionMonths: null | number; from: "austritt" | "hochladen"; hint: string; archived: boolean; documents: number })[];
export type Membership = null | { userId: number; memberNumber: null | string; type: "foerdernd" | "ordentlich"; joinedAt: null | string; leftAt: null | string; notes: null | string };
export type PostImportPreview = { kind: "children" | "members" | "team"; headers: (string)[]; rows: ((string)[])[]; mapping: (null | string)[]; createGroups?: boolean; fileName?: null | string };
export type DocumentTypes = ({ key: string; label: string; scope: "kind" | "person"; retentionMonths: null | number; from: "austritt" | "hochladen"; hint: string; archived?: boolean })[] | null;
export type PatchIntegrationsWebhooksId = { id: number; name: string; url: string; events: (string)[]; format: "slack" | "standard"; active: boolean; createdAt: string; lastDelivery: LastDelivery };
export type Person = { phone?: null | string; street?: null | string; postalCode?: null | string; city?: null | string; notes?: null | string; name: string; email: string };
export type PatchVacationTimeId = { createdAt: string; createdBy: null | number; date: string; end: string; id: number; note: null | string; start: string; userId: number };
export type SetupChecklist = { hidden: boolean; modulesReviewed: boolean; completedAt: null | string; wizardStep: null | string; wizardDoneAt: null | string };
export type GroupHistory = ({ validFrom: string; validTo: null | string; groupId: number; name: string; color: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet" })[];
export type Staff = ({ id: number; name: string; groups: ({ groupId: number; kind: "springer" | "stamm" })[] })[];
export type DeleteVacationStaffUserIdGroupsGroupId = ({ userId: number; groupId: number; kind: "springer" | "stamm"; validFrom: null | string; validTo: null | string })[];
export type GetReviewsQuestions = ({ id: number; text: string; selfText: null | string; kind: "skala" | "text"; sortOrder: number; createdAt: string })[];
export type Status = { since?: string; lastSuccessAt?: string; lastSuccessId?: string; lastDailyAt?: string; lastAttemptAt?: string; lastErrorAt?: string; lastError?: string; failureMailAt?: string; staleMailAt?: string };
export type PatchMembersUserId2 = { memberNumber?: null | string; type?: "foerdernd" | "ordentlich"; joinedAt?: null | string; leftAt?: null | string; notes?: null | string };
export type Children = ({ id: number; firstName: string; lastName: string; startDate: null | string; endDate: null | string })[];
export type PutRosterTemplateUserIdWeekday = { shifts: ({ start: string; end: string; note?: string; groupId?: null | number })[] };
export type PutRosterTemplateUserIdWeekday2 = ({ id: number; userId: number; weekday: number; start: string; end: string; groupId: null | number })[];
export type Retention = { daily: number; weekly: number; monthly: number; extra: number; extraDays: number; maxMonths: number; maxDays?: number };
export type PutTasksIdPurchase = { estimatedCost?: null | number; actualCost?: null | number; purchaseStatus?: "bestellt" | "gekauft" | "offen"; link?: null | string };
export type Rows = ({ line: number; status: "error" | "existing" | "new" | "partial"; label: string; notes: (string)[] })[];
export type Health = { schema: 1; ok: boolean; build: { version: string; gitSha: string; builtAt: null | string }; startedAt: string; database: { status: "error" | "off" | "ok"; migrations: number; lastMigration: null | string }; storage: { kind: "local" | "memory" | "s3" }; scheduler: { status: "error" | "off" | "ok"; failingJobs: (string)[]; leader?: boolean } };
export type Subscription = { readOnly: boolean; phase?: "active" | "canceled" | "free" | "past_due" | "trial" | "trial_expired" | "unpaid"; readOnlyFrom?: null | string; trialEndsAt?: null | string; periodEnd?: null | string; cancelled?: boolean; checkedAt?: string };

export type ApiSchema = {
  "/admissions/:id/appointments": {
    $post: { input: { param: { id: string }; json: { kind: "gespraech" | "hospitation" | "kennenlernen"; date: string; startTime: string; endTime?: null | string; groupId?: null | number; location?: null | string; note?: null | string } }; output: PostAdmissionsIdAppointments; outputFormat: "json"; status: 201 };
  };
  "/admissions/:id/convert": {
    $post: { input: { param: { id: string }; json: { groupId: null | number } }; output: { childId: number; guardians: ({ id: number; name: string; existed: boolean })[]; application: PostAdmissionsIdAppointments }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/admissions/:id/status": {
    $post: { input: { param: { id: string }; json: { status: "abgesagt" | "angebot" | "eingegangen" | "gesichtet" | "gespraech" | "hospitation" | "warteliste" | "zugesagt" | "zurueckgezogen"; note?: null | string; mail?: boolean } }; output: PostAdmissionsIdAppointments; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/admissions/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: { param: { id: string } }; output: PostAdmissionsIdAppointments; outputFormat: "json"; status: ContentfulStatusCode };
    $patch: { input: { param: { id: string }; json: { desiredStart?: string; careHours?: null | number; groupWishId?: null | number; childBirthDate?: null | string } }; output: PostAdmissionsIdAppointments; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/admissions/appointments/:id": {
    $patch: { input: { param: { id: string }; json: { status: "abgesagt" | "stattgefunden"; note?: null | string } }; output: PostAdmissionsIdAppointments; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/admissions/places": {
    $get: { input: { query: { date?: string } }; output: { date: string; groups: ({ groupId: number; name: string; color: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet"; capacity: null | number; occupied: number; promised: number; offered: number; free: null | number })[]; withoutGroup: { occupied: number; promised: number; offered: number } }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/admissions/public/apply": {
    $post: { input: { json: { childFirstName: string; childLastName: string; childBirthDate?: null | string; desiredStart: string; careHours?: null | number; groupWishId?: null | number; contactName: string; contactEmail: string; contactPhone?: null | string; secondName?: null | string; secondEmail?: null | string; secondPhone?: null | string; street?: null | string; postalCode?: null | string; city?: null | string; siblingInKita?: boolean; association?: boolean; motivation?: null | string; involvement?: null | string; questions?: null | string; consent: true; website?: string } }; output: { ok: true; statusUrl: string }; outputFormat: "json"; status: 201 };
  };
  "/admissions/public/form": {
    $get: { input: {  }; output: { open: boolean; kitaName: string; groups: ({ id: number; name: string; ageRange: null | "elementar" | "gemischt" | "krippe" })[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/admissions/public/status/:token/appointments/:id": {
    $post: { input: { param: { id: string; token: string }; json: { response: "abgelehnt" | "bestaetigt"; note?: null | string } }; output: PostAdmissionsPublicStatusTokenAppointmentsId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/admissions/public/status/:token/offer": {
    $post: { input: { param: { token: string }; json: { accept: boolean } }; output: PostAdmissionsPublicStatusTokenAppointmentsId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/admissions/public/status/:token/withdraw": {
    $post: { input: { param: { token: string } }; output: PostAdmissionsPublicStatusTokenAppointmentsId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/admissions/public/status/:token": {
    $get: { input: { param: { token: string } }; output: PostAdmissionsPublicStatusTokenAppointmentsId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/admissions": {
    $get: { input: {  }; output: ({ id: number; subjectId: null | number; tokenExpiresAt: null | string; status: "abgesagt" | "angebot" | "eingegangen" | "gesichtet" | "gespraech" | "hospitation" | "warteliste" | "zugesagt" | "zurueckgezogen"; source: "formular" | "mail" | "persoenlich" | "sonstiges" | "telefon"; childFirstName: string; childLastName: string; childBirthDate: null | string; desiredStart: string; careHours: null | number; groupWishId: null | number; contactName: string; contactEmail: string; contactPhone: null | string; secondName: null | string; secondEmail: null | string; secondPhone: null | string; street: null | string; postalCode: null | string; city: null | string; siblingInKita: boolean; association: boolean; motivation: null | string; involvement: null | string; questions: null | string; consentAt: string; createdAt: string; updatedAt: null | string; childId: null | number; statusLabel: string; nextAppointment: null | { date: string; startTime: string; kind: "gespraech" | "hospitation" | "kennenlernen"; status: "abgelehnt" | "abgesagt" | "bestaetigt" | "stattgefunden" | "vorgeschlagen" } })[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { childFirstName: string; childLastName: string; childBirthDate?: null | string; desiredStart: string; careHours?: null | number; groupWishId?: null | number; contactName: string; contactEmail: string; contactPhone?: null | string; secondName?: null | string; secondEmail?: null | string; secondPhone?: null | string; street?: null | string; postalCode?: null | string; city?: null | string; siblingInKita?: boolean; association?: boolean; motivation?: null | string; involvement?: null | string; questions?: null | string; source: "mail" | "persoenlich" | "sonstiges" | "telefon"; receivedOn?: string; informed: true; sendMail?: boolean } }; output: PostAdmissionsIdAppointments; outputFormat: "json"; status: 201 };
  };
  "/announcements/:id/ack": {
    $post: { input: { param: { id: string } }; output: PostAnnouncementsIdAck; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/announcements/:id/poll/close": {
    $post: { input: { param: { id: string }; json: { closed: boolean } }; output: PostAnnouncementsIdAck; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/announcements/:id/read": {
    $post: { input: { param: { id: string } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/announcements/:id/remind": {
    $post: { input: { param: { id: string } }; output: { reminded: number }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/announcements/:id/vote": {
    $post: { input: { param: { id: string }; json: { optionIds: (number)[] } }; output: PostAnnouncementsIdAck; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/announcements/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: { param: { id: string } }; output: PostAnnouncementsIdAck; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { param: { id: string }; json: PutAnnouncementsId }; output: PostAnnouncementsIdAck; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/announcements/unread": {
    $get: { input: {  }; output: { unread: number; toAcknowledge: number }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/announcements": {
    $get: { input: {  }; output: ({ id: number; subjectId: null | number; title: string; body: string; audienceId: null | number; requiresAck: boolean; pinned: boolean; allowComments: boolean; publishedAt: null | string; createdBy: null | number; createdAt: string; updatedAt: null | string; audience: PostAnnouncementsIdAckAudience | null; authorName: null | string; mine: boolean; canEdit: boolean; readAt: null | string; acknowledgedAt: null | string; hasPoll: boolean; pollOpen: boolean })[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: PutAnnouncementsId }; output: PostAnnouncementsIdAck; outputFormat: "json"; status: 201 };
  };
  "/attendance/day/:date/children/:childId": {
    $put: { input: { param: { date: string; childId: string }; json: { status: null | "abgeholt" | "da" | "fehlt"; arrivedAt?: null | string; leftAt?: null | string } }; output: null | PutAttendanceDayDateChildrenChildId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/attendance/day": {
    $get: { input: { query: { date?: string; groupId?: (string)[] | string } }; output: { date: string; closed: null | { kind: "feiertag" | "schliesszeit"; name: string }; children: (PutAttendanceDayDateChildrenChildId)[]; summary: { total: number; expected: number; present: number; pickedUp: number; sick: number; open: number; unacknowledged: number } }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/attendance/my-children": {
    $get: { input: {  }; output: ({ id: number; firstName: string; lastName: string; endDate: null | string; group: null | { id: number; name: string; color: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet" }; pickupPersons: (GetAttendanceMyChildrenItemPickupPersonsItem)[]; reports: GetAttendanceMyChildrenItemReports; listStartedAt: null | string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/attendance/reports/:id/ack": {
    $post: { input: { param: { id: string } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/attendance/reports/:id/cancel": {
    $post: { input: { param: { id: string } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/attendance/reports/:id": {
    $put: { input: { param: { id: string }; json: { kind: "abholung" | "krank" | "sonstiges" | "spaeter"; startDate: string; endDate?: string; time?: string; pickupPersonId?: number; pickupName?: string; note?: string } }; output: PutAttendanceReportsId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/attendance/reports": {
    $get: { input: { query: { from?: string; to?: string } }; output: GetAttendanceMyChildrenItemReports; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { kind: "abholung" | "krank" | "sonstiges" | "spaeter"; startDate: string; endDate?: string; time?: string; pickupPersonId?: number; pickupName?: string; note?: string; childId: number } }; output: PutAttendanceReportsId; outputFormat: "json"; status: 201 };
  };
  "/attendance/stream": {
    $get: { input: {  }; output: {  }; outputFormat: "body"; status: ContentfulStatusCode };
  };
  "/attention": {
    $get: { input: {  }; output: ({ id: string; source: string; tone: "info" | "warning"; title: string; text?: null | string; link?: null | string; action?: null | { label: string; path: string }; due?: null | string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/audit": {
    $get: { input: { query: { entityType?: string; entityId?: string; before?: (string)[] | string } }; output: ({ id: number; at: string; actorId: null | number; actorName: null | string; action: string; entityType: string; entityId: null | string; subjectId: null | number; summary: string; changes: null | { [key: string]: [(JSONValue)[] | boolean | null | number | { [key: string]: JSONValue } | string, (JSONValue)[] | boolean | null | number | { [key: string]: JSONValue } | string] } })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/auth/invitation": {
    $get: { input: { query: { token: string } }; output: { kind: "account"; email: string; name: string; roleLabel: null } | { kind: "link"; email: null; name: null; roleLabel: null | string }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/auth/link/code": {
    $post: { input: { json: { email: string; code: string } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/auth/link/verify": {
    $post: { input: { json: { token: string } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/auth/link": {
    $post: { input: { json: { email: string } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/auth/login": {
    $post: { input: { json: { email: string; password: string } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/auth/logout": {
    $post: { input: {  }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/auth/me": {
    $get: { input: {  }; output: { id: number; email: string; name: string; roles: (string)[]; permissions: GetAuthMePermissions; isService?: boolean; teamGroupIds: (number)[]; passwordWithoutCurrent?: boolean }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/auth/password": {
    $put: { input: { json: { currentPassword?: string; newPassword: string; endOtherAccess?: boolean } }; output: { ok: true; endedOtherAccess: number }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/auth/register": {
    $post: { input: { json: { token: string; name: string; email?: string; password: string } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/calendar/export.ics": {
    $get: { input: { query: { from: (string)[] | string; to: (string)[] | string; groupId?: (string)[] | string } }; output: string; outputFormat: "body"; status: 200 };
  };
  "/calendar/feed": {
    $delete: { input: {  }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: {  }; output: { active: false } | { active: true; createdAt: string; lastUsedAt: null | string }; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: {  }; output: { url: string; webcal: string; createdAt: string }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/calendar": {
    $get: { input: { query: { from: string; to: string } }; output: GetCalendar; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/documents/:id/versions": {
    $post: { input: { param: { id: string }; json: { fileId: number; note?: null | string } }; output: PostDocumentsIdVersions; outputFormat: "json"; status: 201 };
  };
  "/documents/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: { param: { id: string } }; output: PostDocumentsIdVersions; outputFormat: "json"; status: ContentfulStatusCode };
    $patch: { input: { param: { id: string }; json: { folderId?: null | number; title?: string; description?: null | string; audience?: PostAnnouncementsIdAckAudience; typeKey?: null | string; guardianVisible?: boolean } }; output: PostDocumentsIdVersions; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/documents/folders/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $patch: { input: { param: { id: string }; json: { name?: string; parentId?: null | number; audience?: PostAnnouncementsIdAckAudience } }; output: PatchDocumentsFoldersId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/documents/folders": {
    $get: { input: {  }; output: (PatchDocumentsFoldersId)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { name: string; parentId?: null | number; audience?: PostAnnouncementsIdAckAudience } }; output: PatchDocumentsFoldersId; outputFormat: "json"; status: 201 };
  };
  "/documents/types": {
    $get: { input: {  }; output: GetDocumentsTypes; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { json: { types: ({ key?: string; label: string; scope: "kind" | "person"; retentionMonths: null | number; from: "austritt" | "hochladen"; hint?: string; archived?: boolean })[] } }; output: GetDocumentsTypes; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/documents": {
    $get: { input: { query: { folderId?: string; q?: string; childId?: (string)[] | string; personId?: (string)[] | string } }; output: (PostDocumentsIdVersions)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { folderId?: null | number; childId?: number; personId?: number; typeKey?: null | string; guardianVisible?: boolean; sensitive?: boolean; title: string; description?: null | string; audience?: PostAnnouncementsIdAckAudience; fileId: number; note?: null | string } }; output: PostDocumentsIdVersions; outputFormat: "json"; status: 201 };
  };
  "/duties/accounts/:id/corrections/:cid": {
    $delete: { input: { param: { id: string; cid: string } }; output: {}; outputFormat: "body"; status: 204 };
  };
  "/duties/accounts/:id/corrections": {
    $post: { input: { param: { id: string }; json: { date: string; minutes: number; note: string } }; output: { createdAt: string; createdBy: null | number; date: string; familyId: number; id: number; minutes: number; note: string; taskId: null | number }; outputFormat: "json"; status: 201 };
  };
  "/duties/accounts/:id/target": {
    $put: { input: { param: { id: string }; json: { year: number; hours: null | number; note?: null | string } }; output: PutDutiesAccountsIdTarget; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/duties/accounts/:id": {
    $get: { input: { param: { id: string }; query: { year?: (string)[] | string } }; output: { year: { year: number; from: string; to: string; label: string }; account: PutDutiesAccountsIdTarget; duties: ({ slotId: number; date: string; label: string; countsHours: boolean; status: "ausgefallen" | "geplant"; minutes: number; userName: null | string; past: boolean })[]; corrections: ({ id: number; date: string; minutes: number; note: string; createdBy: null | string })[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/duties/accounts": {
    $get: { input: { query: { year?: (string)[] | string } }; output: { year: { year: number; from: string; to: string; label: string }; defaultHours: number; accounts: (PutDutiesAccountsIdTarget)[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/duties/assignments/:id/confirm": {
    $post: { input: { param: { id: string } }; output: PostDutiesAssignmentsIdConfirm; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/duties/assignments/:id/offer": {
    $post: { input: { param: { id: string }; json: { offered: boolean } }; output: PostDutiesAssignmentsIdConfirm; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/duties/assignments/:id/take": {
    $post: { input: { param: { id: string }; json: { familyId?: number } }; output: PostDutiesAssignmentsIdConfirm; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/duties/assignments/:id": {
    $delete: { input: { param: { id: string } }; output: PostDutiesAssignmentsIdConfirm; outputFormat: "json"; status: ContentfulStatusCode };
    $patch: { input: { param: { id: string }; json: { status?: "ausgefallen" | "geplant"; minutes?: null | number; userId?: null | number } }; output: PostDutiesAssignmentsIdConfirm; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/duties/distribute": {
    $post: { input: { json: { from: string; to: string; typeId?: number; dryRun?: boolean } }; output: { proposals: ({ slotId: number; date: string; label: string; familyId: number; familyName: string })[]; applied: false } | { proposals: ({ slotId: number; date: string; label: string; familyId: number; familyName: string })[]; applied: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/duties/overview": {
    $get: { input: {  }; output: { year: { year: number; from: string; to: string; label: string }; families: ({ id: number; name: string; account: PutDutiesAccountsIdTarget })[]; upcoming: (PostDutiesAssignmentsIdConfirm)[]; offered: (PostDutiesAssignmentsIdConfirm)[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/duties/series/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $put: { input: { param: { id: string }; json: PutDutiesSeriesId }; output: { id: number; typeId: number; weekday: number; intervalWeeks: number; startTime: null | string; endTime: null | string; minutes: number; capacity: number; groupId: null | number; validFrom: string; validTo: null | string; skipClosed: boolean; note: null | string; createdAt: string; created: number; removed: number }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/duties/series": {
    $get: { input: {  }; output: ({ id: number; typeId: number; weekday: number; intervalWeeks: number; startTime: null | string; endTime: null | string; minutes: number; capacity: number; groupId: null | number; validFrom: string; validTo: null | string; skipClosed: boolean; note: null | string; createdAt: string; typeName: string })[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: PutDutiesSeriesId }; output: { created: number; capacity: number; createdAt: string; endTime: null | string; groupId: null | number; id: number; intervalWeeks: number; minutes: number; note: null | string; skipClosed: boolean; startTime: null | string; typeId: number; validFrom: string; validTo: null | string; weekday: number }; outputFormat: "json"; status: 201 };
  };
  "/duties/slots/:id/assign": {
    $post: { input: { param: { id: string }; json: { familyId: number; userId?: null | number } }; output: PostDutiesAssignmentsIdConfirm; outputFormat: "json"; status: 201 };
  };
  "/duties/slots/:id/signup": {
    $post: { input: { param: { id: string }; json: { familyId?: number } }; output: PostDutiesAssignmentsIdConfirm; outputFormat: "json"; status: 201 };
  };
  "/duties/slots/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: { param: { id: string } }; output: PostDutiesAssignmentsIdConfirm; outputFormat: "json"; status: ContentfulStatusCode };
    $patch: { input: { param: { id: string }; json: { typeId?: number; startTime?: null | string; endTime?: null | string; minutes?: number; capacity?: number; groupId?: null | number; note?: null | string; date?: string } }; output: PostDutiesAssignmentsIdConfirm; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/duties/slots": {
    $get: { input: { query: { from: (string)[] | string; to: (string)[] | string; typeId?: (string)[] | string } }; output: (PostDutiesAssignmentsIdConfirm)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { typeId: number; startTime?: null | string; endTime?: null | string; minutes?: number; capacity?: number; groupId?: null | number; note?: null | string; date: string } }; output: PostDutiesAssignmentsIdConfirm; outputFormat: "json"; status: 201 };
  };
  "/duties/types/:id": {
    $patch: { input: { param: { id: string }; json: { name?: string; description?: null | string; defaultMinutes?: number; capacity?: number; showsInRoster?: boolean; countsHours?: boolean; archived?: boolean } }; output: PatchDutiesTypesId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/duties/types": {
    $get: { input: {  }; output: (PatchDutiesTypesId)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { name: string; description?: null | string; defaultMinutes: number; capacity: number; showsInRoster?: boolean; countsHours?: boolean } }; output: { archivedAt: null | string; capacity: number; countsHours: boolean; createdAt: string; defaultMinutes: number; description: null | string; id: number; name: string; showsInRoster: boolean }; outputFormat: "json"; status: 201 };
  };
  "/events/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: { param: { id: string } }; output: GetEventsId; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { param: { id: string }; json: PutEventsId }; output: GetEventsId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/events/tags": {
    $get: { input: {  }; output: ({ tag: string; count: number })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/events": {
    $post: { input: { json: PutEventsId }; output: GetEventsId; outputFormat: "json"; status: 201 };
  };
  "/export/download": {
    $get: { input: { query: { files?: "0" | "1" } }; output: {  }; outputFormat: "body"; status: ContentfulStatusCode };
  };
  "/export": {
    $get: { input: {  }; output: { areas: ({ label: string; module: null | string; off: boolean; rows: number; tables: number; key: string; moduleLabel: null | "Anwesenheit & Meldungen" | "Belegung & Personal" | "Dienstplan" | "Dokumente" | "Familiendienste" | "Mitarbeitergespräche" | "Mitteilungen" | "Personalgewinnung" | "Platzvergabe" | "Projekte & Aufgaben" | "Termine" | "Urlaub" | "Vereinsmitglieder" | "Wiki" })[]; files: { count: number; distinct: number; bytes: number }; recent: ({ at: string; by: null | string; summary: string })[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/families/change-requests/:id": {
    $post: { input: { param: { id: string }; json: { status: "abgelehnt" | "erledigt"; response?: null | string } }; output: PostFamiliesChangeRequestsId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/families/change-requests": {
    $get: { input: {  }; output: ({ id: number; childId: number; requestedBy: null | number; message: string; consentKind: null | string; status: "abgelehnt" | "erledigt" | "offen"; response: null | string; handledBy: null | number; handledAt: null | string; createdAt: string; requestedByName: null | string; handledByName: null | string; child: { id: number; firstName: string; lastName: string } })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/families/children/:id/guardians/:userId": {
    $delete: { input: { param: { id: string; userId: string } }; output: DeleteFamiliesChildrenIdGuardiansUserId; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { param: { id: string; userId: string }; json: { relation?: null | string } }; output: DeleteFamiliesChildrenIdGuardiansUserId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/families/children/:id/pickup/:pid": {
    $delete: { input: { param: { id: string; pid: string } }; output: {}; outputFormat: "body"; status: 204 };
    $patch: { input: { param: { id: string; pid: string }; json: { name?: string; phone?: null | string; relation?: null | string; note?: null | string; validUntil?: null | string; canPickUp?: boolean; isEmergency?: boolean } }; output: GetAttendanceMyChildrenItemPickupPersonsItem; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/families/children/:id/pickup": {
    $get: { input: { param: { id: string } }; output: (GetAttendanceMyChildrenItemPickupPersonsItem)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { param: { id: string }; json: { name: string; phone?: null | string; relation?: null | string; note?: null | string; validUntil?: null | string; canPickUp?: boolean; isEmergency?: boolean } }; output: { canPickUp: boolean; childId: number; createdAt: string; createdBy: null | number; id: number; isEmergency: boolean; name: string; note: null | string; phone: null | string; relation: null | string; validUntil: null | string }; outputFormat: "json"; status: 201 };
  };
  "/families/children/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: { param: { id: string } }; output: { id: number; firstName: string; lastName: string; birthDate: null | string; startDate: null | string; endDate: null | string; careHours: null | number; notes: null | string; allergies: null | string; careNotes: null | string; voucher: null | string; integrationStatus: boolean; careScope: null | string; staffingFlags: (string)[]; createdAt: string; group: null | { id: number; name: string; color: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet" }; groupHistory: GroupHistory; guardians: ({ userId: number; name: string; email: string; relation: null | string; phone: null | string; sharing: { shares: boolean; blocked: boolean; blockNote: null | string; blockedAt: null | string } })[]; consents: GetFamiliesChildrenIdConsents; changeRequests: PostFamiliesChangeRequestsId }; outputFormat: "json"; status: ContentfulStatusCode };
    $patch: { input: { param: { id: string }; json: { birthDate?: null | string; groupId?: null | number; groupFrom?: null | string; startDate?: null | string; endDate?: null | string; careHours?: null | number; notes?: null | string; allergies?: null | string; careNotes?: null | string; voucher?: null | string; integrationStatus?: boolean; firstName?: string; lastName?: string } }; output: DeleteFamiliesChildrenIdGuardiansUserId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/families/children": {
    $get: { input: {  }; output: (DeleteFamiliesChildrenIdGuardiansUserId)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { firstName: string; lastName: string; birthDate?: null | string; groupId?: null | number; groupFrom?: null | string; startDate?: null | string; endDate?: null | string; careHours?: null | number; notes?: null | string; allergies?: null | string; careNotes?: null | string; voucher?: null | string; integrationStatus?: boolean } }; output: DeleteFamiliesChildrenIdGuardiansUserId; outputFormat: "json"; status: 201 };
  };
  "/families/guardians/:userId/sharing-block": {
    $delete: { input: { param: { userId: string } }; output: { shares: boolean; blocked: boolean; blockNote: null | string; blockedAt: null | string }; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { param: { userId: string }; json: { note?: string } }; output: { shares: boolean; blocked: boolean; blockNote: null | string; blockedAt: null | string }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/families/guardians/:userId": {
    $delete: { input: { param: { userId: string } }; output: {}; outputFormat: "body"; status: 204 };
  };
  "/families/guardians": {
    $get: { input: {  }; output: (GetFamiliesGuardiansItem)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { userId?: number; person?: Person; childId?: number; relation?: null | string; invite?: boolean } }; output: GetFamiliesGuardiansItem; outputFormat: "json"; status: 201 };
  };
  "/families/households/:id/children/:childId": {
    $delete: { input: { param: { id: string; childId: string } }; output: DeleteFamiliesHouseholdsIdChildrenChildId; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { param: { id: string; childId: string } }; output: DeleteFamiliesHouseholdsIdChildrenChildId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/families/households/:id/members/:userId": {
    $delete: { input: { param: { id: string; userId: string } }; output: DeleteFamiliesHouseholdsIdChildrenChildId; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { param: { id: string; userId: string }; json: { primaryContact?: boolean } }; output: DeleteFamiliesHouseholdsIdChildrenChildId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/families/households/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $patch: { input: { param: { id: string }; json: { name?: string; note?: null | string } }; output: DeleteFamiliesHouseholdsIdChildrenChildId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/families/households/mine": {
    $get: { input: {  }; output: ({ id: number; name: string; createdAt: string; children: Children; active: boolean; note: null | string; members: ({ id: number; name: string; email: string; primaryContact: boolean } | { id: number; name: string; primaryContact: boolean; email: null })[] })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/families/households": {
    $get: { input: {  }; output: (DeleteFamiliesHouseholdsIdChildrenChildId)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { name: string; note?: null | string } }; output: DeleteFamiliesHouseholdsIdChildrenChildId; outputFormat: "json"; status: 201 };
  };
  "/files/:id": {
    $get: { input: { param: { id: string }; query: { inline?: string } }; output: {  }; outputFormat: "body"; status: ContentfulStatusCode };
  };
  "/files": {
    $post: { input: { query: { sensitive?: string } }; output: PostFiles; outputFormat: "json"; status: 201 };
  };
  "/groups/:id/archive": {
    $post: { input: { param: { id: string }; json: { archived: boolean } }; output: PostGroupsIdArchive; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/groups/:id": {
    $patch: { input: { param: { id: string }; json: { name?: string; color?: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet"; ageRange?: null | "elementar" | "gemischt" | "krippe"; capacity?: null | number; description?: null | string; sortOrder?: number } }; output: PostGroupsIdArchive; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/groups": {
    $get: { input: { query: { archived?: "0" | "1" } }; output: (PostGroupsIdArchive)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { name: string; color?: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet"; ageRange?: null | "elementar" | "gemischt" | "krippe"; capacity?: null | number; description?: null | string; sortOrder?: number } }; output: { ageRange: null | "elementar" | "gemischt" | "krippe"; archivedAt: null | string; capacity: null | number; color: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet"; createdAt: string; description: null | string; id: number; name: string; sortOrder: number }; outputFormat: "json"; status: 201 };
  };
  "/health": {
    $get: { input: {  }; output: Health; outputFormat: "json"; status: ContentfulStatusCode }
      | { input: {  }; output: Health; outputFormat: "json"; status: 503 };
  };
  "/hiring/applications/:id/appointments": {
    $post: { input: { param: { id: string }; json: { kind: "gespraech" | "probetag"; date: string; startTime: string; endTime?: null | string; location?: null | string; note?: null | string; participantIds?: (number)[] } }; output: PostHiringApplicationsIdAppointments; outputFormat: "json"; status: 201 };
  };
  "/hiring/applications/:id/files/:fileId": {
    $delete: { input: { param: { id: string; fileId: string } }; output: PostHiringApplicationsIdAppointments; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/applications/:id/files": {
    $post: { input: { param: { id: string }; json: { fileId: number } }; output: PostHiringApplicationsIdAppointments; outputFormat: "json"; status: 201 };
  };
  "/hiring/applications/:id/hire": {
    $post: { input: { param: { id: string }; json: { startDate: string; weeklyHours: null | number; weekdays: (number)[]; invite?: boolean; mail?: boolean; onboarding?: boolean } }; output: { userId: number; application: PostHiringApplicationsIdAppointments }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/applications/:id/status": {
    $post: { input: { param: { id: string }; json: { status: "absage" | "angebot" | "eingegangen" | "gespraech" | "probetag" | "pruefung" | "zurueckgezogen"; note?: null | string; mail?: boolean } }; output: PostHiringApplicationsIdAppointments; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/applications/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: { param: { id: string } }; output: PostHiringApplicationsIdAppointments; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/applications": {
    $get: { input: {  }; output: { canManage: boolean; applications: ({ id: number; postingId: null | number; subjectId: null | number; tokenExpiresAt: null | string; status: "absage" | "angebot" | "eingegangen" | "eingestellt" | "gespraech" | "probetag" | "pruefung" | "zurueckgezogen"; source: "formular" | "mail" | "persoenlich" | "sonstiges" | "telefon"; name: string; email: string; phone: null | string; earliestStart: null | string; hoursWish: null | number; qualification: null | string; message: null | string; poolConsent: boolean; consentAt: string; createdAt: string; updatedAt: null | string; staffUserId: null | number; statusLabel: string; postingTitle: string; files: number; nextAppointment: null | { date: string; startTime: string; kind: "gespraech" | "probetag"; status: "abgelehnt" | "abgesagt" | "bestaetigt" | "stattgefunden" | "vorgeschlagen" } })[] }; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { postingId?: null | number; name: string; email: string; phone?: null | string; earliestStart?: null | string; hoursWish?: null | number; qualification?: null | string; message?: null | string; source: "mail" | "persoenlich" | "sonstiges" | "telefon"; receivedOn?: string; informed: true; sendMail?: boolean; fileIds?: (number)[] } }; output: PostHiringApplicationsIdAppointments; outputFormat: "json"; status: 201 };
  };
  "/hiring/appointments/:id": {
    $patch: { input: { param: { id: string }; json: { status: "abgesagt" | "stattgefunden"; note?: null | string } }; output: PostHiringApplicationsIdAppointments; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/onboarding/:userId/items": {
    $post: { input: { param: { userId: string }; json: { title: string; responsible: "leitung" | "person" | "team" | "vorstand"; dueDate: null | string; hint?: null | string } }; output: { userId: number; name: string; items: (PostHiringOnboardingUserIdItemsItemItem)[] }; outputFormat: "json"; status: 201 };
  };
  "/hiring/onboarding/:userId": {
    $delete: { input: { param: { userId: string } }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: { param: { userId: string } }; output: { userId: number; name: string; items: (PostHiringOnboardingUserIdItemsItemItem)[] }; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { param: { userId: string }; json: { startDate: string } }; output: { userId: number; name: string; items: (PostHiringOnboardingUserIdItemsItemItem)[] }; outputFormat: "json"; status: 201 };
  };
  "/hiring/onboarding/items/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $patch: { input: { param: { id: string }; json: { done?: boolean; note?: null | string; dueDate?: null | string; title?: string; responsible?: "leitung" | "person" | "team" | "vorstand" } }; output: PostHiringOnboardingUserIdItemsItemItem; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/onboarding/mine/:id": {
    $patch: { input: { param: { id: string }; json: { done: boolean } }; output: {}; outputFormat: "body"; status: 204 };
  };
  "/hiring/onboarding/mine": {
    $get: { input: {  }; output: { items: ({ id: number; userId: number; title: string; hint: null | string; responsible: "leitung" | "person" | "team" | "vorstand"; dueDate: null | string; position: number; doneAt: null | string; createdAt: string })[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/onboarding/template": {
    $get: { input: {  }; output: GetHiringOnboardingTemplate; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { json: { items: ({ title: string; hint?: string; responsible: "leitung" | "person" | "team" | "vorstand"; offsetDays: number })[] } }; output: GetHiringOnboardingTemplate; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/onboarding": {
    $get: { input: {  }; output: ({ userId: number; name: string; nextDue: null | string; total: number; done: number; overdue: number })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/postings/:id/status": {
    $post: { input: { param: { id: string }; json: { status: "entwurf" | "geschlossen" | "offen" } }; output: PostHiringPostingsIdStatus; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/postings/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $patch: { input: { param: { id: string }; json: PatchHiringPostingsId }; output: PostHiringPostingsIdStatus; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/postings": {
    $get: { input: {  }; output: ({ id: number; title: string; kind: "assistenz" | "ausbildung" | "aushilfe" | "fachkraft" | "fsj_bfd" | "kueche" | "praktikum" | "sonstiges"; hoursMin: null | number; hoursMax: null | number; startDate: null | string; fixedTermUntil: null | string; description: string; status: "entwurf" | "geschlossen" | "offen"; createdBy: null | number; createdAt: string; publishedAt: null | string; closedAt: null | string; kindLabel: string; hoursText: string; applications: { total: number; open: number } })[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: PatchHiringPostingsId }; output: PostHiringPostingsIdStatus; outputFormat: "json"; status: 201 };
  };
  "/hiring/public/apply": {
    $post: { input: {  }; output: { ok: true; statusUrl: string }; outputFormat: "json"; status: 201 };
  };
  "/hiring/public/postings/:id": {
    $get: { input: { param: { id: string } }; output: GetHiringPublicPostingsId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/public/postings": {
    $get: { input: {  }; output: { kitaName: string; unsolicited: boolean; postings: (GetHiringPublicPostingsId)[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/public/status/:token/appointments/:id": {
    $post: { input: { param: { id: string; token: string }; json: { response: "abgelehnt" | "bestaetigt"; note?: null | string } }; output: PostHiringPublicStatusTokenAppointmentsId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/public/status/:token/offer": {
    $post: { input: { param: { token: string }; json: { accept: boolean } }; output: PostHiringPublicStatusTokenAppointmentsId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/public/status/:token/withdraw": {
    $post: { input: { param: { token: string } }; output: PostHiringPublicStatusTokenAppointmentsId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/public/status/:token": {
    $get: { input: { param: { token: string } }; output: PostHiringPublicStatusTokenAppointmentsId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/hiring/team": {
    $get: { input: {  }; output: ({ id: number; name: string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/ical/:file": {
    $get: { input: { param: { file: string } }; output: string; outputFormat: "body"; status: 200 };
  };
  "/import/batches/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
  };
  "/import/batches": {
    $get: { input: {  }; output: ({ id: number; kind: "children" | "members" | "team"; fileName: null | string; createdAt: string; createdBy: null | string; counts: Counts; undoneAt: null | string; canUndo: boolean; undoBlocker: null | string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/import/fields": {
    $get: { input: {  }; output: { children: ({ key: string; label: string })[]; members: ({ key: string; label: string })[]; team: ({ key: string; label: string })[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/import/parse": {
    $post: { input: {  }; output: { headers: (string)[]; rows: ((string)[])[]; truncated: boolean; fileName: string; mapping: (null | string)[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/import/preview": {
    $post: { input: { json: PostImportPreview }; output: { rows: Rows; counts: Counts; newGroups: (string)[]; ignored: (string)[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/import/templates/:kind": {
    $get: { input: { param: { kind: string } }; output: string; outputFormat: "body"; status: ContentfulStatusCode };
  };
  "/import": {
    $post: { input: { json: PostImportPreview }; output: { rows: Rows; counts: Counts; newGroups: (string)[]; ignored: (string)[]; batchId: number }; outputFormat: "json"; status: 201 };
  };
  "/integrations/catalog": {
    $get: { input: {  }; output: { apiUrl: string; mcpUrl: string; operations: ({ name: string; method: "DELETE" | "GET" | "PATCH" | "POST" | "PUT"; path: string; tag: string; summary: string; available: boolean })[]; permissions: GetIntegrationsCatalogPermissions; kitaKeyPermissions: GetIntegrationsCatalogPermissions; events: ({ key: "admission.received" | "announcement.published" | "attendance.report_cancelled" | "attendance.report_created" | "attendance.report_updated" | "duty.open_week" | "duty.signed_up" | "event.created" | "event.deleted" | "event.updated" | "hiring.application_received" | "task.created" | "task.updated"; label: "Aufgabe angelegt" | "Aufgabe geändert (z. B. Status)" | "Familie hat sich für einen Dienst eingetragen" | "Meldung abgegeben (krank, Urlaub, später, andere Abholung …)" | "Meldung geändert" | "Meldung zurückgenommen" | "Mitteilung veröffentlicht" | "Neue Bewerbung auf eine Stelle (ohne Namen)" | "Neue Bewerbung über das Formular" | "Termin angelegt" | "Termin gelöscht" | "Termin geändert" | "Wochenüberblick (montags): Dienste dieser Woche mit freien Plätzen" })[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/integrations/export/:file": {
    $get: { input: { param: { file: string } }; output: string; outputFormat: "body"; status: 200 };
  };
  "/integrations/grants/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
  };
  "/integrations/grants/all": {
    $get: { input: {  }; output: ({ id: number; userId: number; app: string; appHost: string; scopes: GetAuthMePermissions | null; readOnly: boolean; createdAt: string; lastUsedAt: null | string; owner: string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/integrations/grants": {
    $get: { input: {  }; output: ({ id: number; userId: number; app: string; appHost: string; scopes: GetAuthMePermissions | null; readOnly: boolean; createdAt: string; lastUsedAt: null | string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/integrations/kita-keys/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
  };
  "/integrations/kita-keys": {
    $get: { input: {  }; output: ({ id: number; name: string; prefix: string; scopes: GetAuthMePermissions | null; readOnly: boolean; createdAt: string; expiresAt: null | string; lastUsedAt: null | string; owner?: string; userId?: number; account: string })[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { name: string; readOnly?: boolean; expiresInDays?: null | number; scopes: GetAuthMePermissions } }; output: { id: number; name: string; prefix: string; scopes: GetAuthMePermissions | null; readOnly: boolean; createdAt: string; expiresAt: null | string; lastUsedAt: null | string; owner?: string; userId?: number; account: string; token: string }; outputFormat: "json"; status: 201 };
  };
  "/integrations/tokens/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
  };
  "/integrations/tokens/all": {
    $get: { input: {  }; output: GetIntegrationsTokensAll; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/integrations/tokens": {
    $get: { input: {  }; output: GetIntegrationsTokensAll; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { name: string; scopes: GetAuthMePermissions | null; readOnly?: boolean; expiresInDays?: null | number } }; output: { id: number; name: string; prefix: string; scopes: GetAuthMePermissions | null; readOnly: boolean; createdAt: string; expiresAt: null | string; lastUsedAt: null | string; owner?: string; userId?: number; token: string }; outputFormat: "json"; status: 201 };
  };
  "/integrations/webhooks/:id/deliveries": {
    $get: { input: { param: { id: string } }; output: ({ id: number; eventId: string; eventType: string; createdAt: string; attempts: number; deliveredAt: null | string; failedAt: null | string; nextAttemptAt: null | string; lastStatus: null | number; lastError: null | string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/integrations/webhooks/:id/secret": {
    $post: { input: { param: { id: string } }; output: { secret: string }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/integrations/webhooks/:id/test": {
    $post: { input: { param: { id: string } }; output: { eventId: string }; outputFormat: "json"; status: 202 };
  };
  "/integrations/webhooks/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $patch: { input: { param: { id: string }; json: { name?: string; url?: string; events?: (string)[]; format?: "slack" | "standard"; active?: boolean } }; output: PatchIntegrationsWebhooksId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/integrations/webhooks": {
    $get: { input: {  }; output: (PatchIntegrationsWebhooksId)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { name: string; url: string; events: (string)[]; format?: "slack" | "standard"; active?: boolean } }; output: { id: number; name: string; url: string; events: (string)[]; format: "slack" | "standard"; active: boolean; createdAt: string; lastDelivery: LastDelivery; secret: string }; outputFormat: "json"; status: 201 };
  };
  "/invite-links/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
  };
  "/invite-links": {
    $get: { input: {  }; output: { links: ({ id: number; roleKey: null | string; roleLabel: null | string; note: null | string; createdBy: null | string; createdAt: string; expiresAt: string; usedAt: null | string; usedBy: null | string; revokedAt: null | string; status: string })[]; excludedRoles: (string)[] }; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { roleKey: string; days?: number; note?: string } }; output: { id: number; url: string }; outputFormat: "json"; status: 201 };
  };
  "/kita/hello": {
    $get: { input: {  }; output: { name: string; logoUrl: null | string; greeting: null | string; indexed: boolean; address: null | { street: null | string; postalCode: null | string; city: null | string }; openingHours: null | string; phone: null | string; email: null | string; website: null | string; applyOpen: boolean; imprint: { provider: string; address: { street: null | string; postalCode: null | string; city: null | string }; phone: null | string; email: null | string; registerNumber: null | string; legalNotice: null | string }; privacyUrl: null | string }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/kita/logo": {
    $put: { input: { json: { fileId: null | number } }; output: { logoUrl: null | string }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/kita/manifest.webmanifest": {
    $get: { input: {  }; output: string; outputFormat: "body"; status: ContentfulStatusCode };
  };
  "/kita/public": {
    $get: { input: {  }; output: { name: string; logoUrl: null | string; hello: boolean; sourceUrl: string }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/kita": {
    $get: { input: {  }; output: { id: number; name: string; associationName: null | string; registerNumber: null | string; street: null | string; postalCode: null | string; city: null | string; phone: null | string; email: null | string; website: null | string; openingHours: null | string; logoFileId: null | number; iban: null | string }; outputFormat: "json"; status: ContentfulStatusCode };
    $patch: { input: { json: { name?: string; associationName?: null | string; registerNumber?: null | string; street?: null | string; postalCode?: null | string; city?: null | string; phone?: null | string; email?: null | string; website?: null | string; openingHours?: null | string; iban?: null | string } }; output: { id: number; name: string; associationName: null | string; registerNumber: null | string; street: null | string; postalCode: null | string; city: null | string; phone: null | string; email: null | string; website: null | string; openingHours: null | string; iban: null | string; logoFileId: null | number }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/members/:userId": {
    $delete: { input: { param: { userId: string } }; output: {}; outputFormat: "body"; status: 204 };
    $patch: { input: { param: { userId: string }; json: PatchMembersUserId2 }; output: PatchMembersUserId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/members": {
    $get: { input: {  }; output: (PatchMembersUserId)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { userId?: number; person?: Person; membership?: PatchMembersUserId2; invite?: boolean } }; output: PatchMembersUserId; outputFormat: "json"; status: 201 };
  };
  "/my/children/:id/care-info": {
    $patch: { input: { param: { id: string }; json: { allergies: null | string; careNotes: null | string } }; output: { allergies: null | string; careNotes: null | string }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/my/children/:id/change-requests": {
    $post: { input: { param: { id: string }; json: { message: string } }; output: PostFamiliesChangeRequestsId; outputFormat: "json"; status: 201 };
  };
  "/my/children/:id/consents/:kind/request": {
    $post: { input: { param: { id: string; kind: string } }; output: PostFamiliesChangeRequestsId; outputFormat: "json"; status: 201 };
  };
  "/my/children/:id/consents/:kind/revoke": {
    $post: { input: { param: { id: string; kind: string } }; output: GetFamiliesChildrenIdConsents; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/my/children/:id/consents": {
    $post: { input: { param: { id: string }; json: { answers: { [key: string]: boolean } } }; output: GetFamiliesChildrenIdConsents; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/my/children/:id/health-consent": {
    $post: { input: { param: { id: string }; json: { granted: boolean } }; output: GetFamiliesChildrenIdConsents; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/my/children": {
    $get: { input: {  }; output: ({ id: number; firstName: string; lastName: string; birthDate: null | string; startDate: null | string; endDate: null | string; careHours: null | number; allergies: null | string; careNotes: null | string; group: null | { id: number; name: string; color: "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet" }; team: ({ id: number; name: string })[]; guardians: ({ id: number; name: string; relation: null | string; me: boolean; email: null | string; phone: null | string })[]; contacts: (GetAttendanceMyChildrenItemPickupPersonsItem)[]; consents: GetFamiliesChildrenIdConsents; changeRequests: PostFamiliesChangeRequestsId; upcoming: GetCalendar })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/my/profile": {
    $get: { input: {  }; output: GetMyProfile; outputFormat: "json"; status: ContentfulStatusCode };
    $patch: { input: { json: { phone?: null | string; street?: null | string; postalCode?: null | string; city?: null | string } }; output: GetMyProfile; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/my/sharing": {
    $get: { input: {  }; output: { shares: boolean; blocked: boolean }; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { json: { shares: boolean } }; output: { shares: boolean; blocked: boolean }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/notifications/:id/read": {
    $post: { input: { param: { id: string } }; output: { unread: number }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/notifications/preferences": {
    $get: { input: {  }; output: ({ category: "aufgaben" | "aufnahme" | "betreuung" | "dienste" | "dienstplan" | "feedback" | "kommentare" | "mitteilungen" | "personal" | "system" | "termine" | "urlaub" | "wiki"; label: string; email: boolean; push: boolean; default: boolean; pushDefault: boolean })[]; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { json: { category: "aufgaben" | "aufnahme" | "betreuung" | "dienste" | "dienstplan" | "feedback" | "kommentare" | "mitteilungen" | "personal" | "system" | "termine" | "urlaub" | "wiki"; email?: boolean; push?: boolean } }; output: { category: "aufgaben" | "aufnahme" | "betreuung" | "dienste" | "dienstplan" | "feedback" | "kommentare" | "mitteilungen" | "personal" | "system" | "termine" | "urlaub" | "wiki"; email: boolean; push: boolean }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/notifications/push/devices/:id": {
    $patch: { input: { param: { id: string }; json: { discreet: boolean } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/notifications/push/devices/remove": {
    $post: { input: { json: { id?: number; endpoint?: string } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/notifications/push/devices": {
    $get: { input: {  }; output: ({ id: number; endpoint: string; label: null | string; discreet: boolean; createdAt: string; lastSuccessAt: null | string })[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { endpoint: string; keys: { p256dh: string; auth: string }; label?: null | string } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/notifications/push/key": {
    $get: { input: {  }; output: { publicKey: string }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/notifications/push/test": {
    $post: { input: {  }; output: { devices: number; delivered: number }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/notifications/read-all": {
    $post: { input: {  }; output: { unread: number }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/notifications/stream": {
    $get: { input: {  }; output: {  }; outputFormat: "body"; status: ContentfulStatusCode };
  };
  "/notifications/unread": {
    $get: { input: {  }; output: { unread: number }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/notifications": {
    $get: { input: { query: { before?: (string)[] | string } }; output: { items: ({ id: number; userId: number; category: "aufgaben" | "aufnahme" | "betreuung" | "dienste" | "dienstplan" | "feedback" | "kommentare" | "mitteilungen" | "personal" | "system" | "termine" | "urlaub" | "wiki"; kind: string; subjectId: null | number; title: string; body: null | string; link: null | string; createdAt: string; readAt: null | string })[]; unread: number }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/oauth/decision": {
    $post: { input: { json: { params: { [key: string]: string }; allow: boolean; readOnly?: boolean; scopes?: GetAuthMePermissions | null } }; output: { redirectTo: string }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/oauth/register": {
    $post: { input: {  }; output: { client_id: string; client_id_issued_at: number; client_name: string; redirect_uris: (string)[]; grant_types: (string)[]; response_types: (string)[]; token_endpoint_auth_method: string }; outputFormat: "json"; status: 201 };
  };
  "/oauth/request": {
    $get: { input: {  }; output: { client: { name: string; redirectHost: string }; forceReadOnly: boolean; permissions: GetIntegrationsCatalogPermissions }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/oauth/revoke": {
    $post: { input: {  }; output: null; outputFormat: "body"; status: 200 };
  };
  "/oauth/token": {
    $post: { input: {  }; output: { access_token: string; token_type: string; expires_in: number; refresh_token: string; scope: string } | { error: string; error_description: string }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/onboarding/checklist": {
    $patch: { input: { json: { hidden?: boolean; modulesReviewed?: boolean; wizardStep?: "finish" | "groups" | "invites" | "modules" | "people" | "profile" | "rights"; wizardDone?: boolean } }; output: PatchOnboardingChecklist; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/onboarding/flags/:key": {
    $put: { input: { param: { key: string }; json: { on: boolean } }; output: PatchOnboardingChecklist; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/onboarding/flags": {
    $delete: { input: {  }; output: PatchOnboardingChecklist; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/onboarding": {
    $get: { input: {  }; output: PatchOnboardingChecklist; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/people/:id": {
    $get: { input: { param: { id: string } }; output: { id: number; name: string; email: string; active: boolean; phone: null | string; street: null | string; postalCode: null | string; city: null | string; notes: null | string; hasLogin: boolean; roles: (string)[]; isMember: boolean; isGuardian: boolean; canEdit: boolean; membership: Membership; children: ({ id: number; firstName: string; lastName: string; birthDate: null | string; relation: null | string })[] }; outputFormat: "json"; status: ContentfulStatusCode };
    $patch: { input: { param: { id: string }; json: { phone?: null | string; street?: null | string; postalCode?: null | string; city?: null | string; notes?: null | string; name?: string; email?: string } }; output: GetMyProfile; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/people": {
    $get: { input: { query: { q: string } }; output: ({ id: number; name: string; email: string; roles: (string)[] })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/planning/children/:id": {
    $put: { input: { param: { id: string }; json: { careScope: null | string; flags: (string)[] } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/planning/day": {
    $get: { input: { query: { date?: string } }; output: { date: string; closed: null | { kind: "feiertag" | "schliesszeit"; name: string }; dailyHoursPerFte: number; rosterPublished: boolean; groups: ({ groupId: null | number; name: string; color: null | "amber" | "brand" | "emerald" | "orange" | "rose" | "sky" | "slate" | "violet"; children: number; expected: number; present: number; needHours: number; rosterHours: number; diffHours: number; shifts: ({ id: number; name: null | string; start: string; end: string })[]; absent: ({ id: number; name: null | string; start: string; end: string; label: string })[]; uncoveredHours: number; short: boolean; slots: ({ hour: number; staff: number; children: number; fromAttendance: boolean; childrenPerStaff: null | number })[] })[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/planning/detail": {
    $get: { input: { query: { from?: string; months?: (string)[] | string; scenario?: (string)[] | string; includeOffers?: "0" | "1" } }; output: { summary: GetPlanningDetailSummary; children: ({ key: string; source: "application" | "child" | "scenario"; id: null | number; name: string; groupId: null | number; ageBand: null | string; scope: null | string; scopeSet: boolean; flags: (string)[]; baseFte: null | number; surcharges: ({ key: string; fte: number })[]; totalFte: number; problem: null | "no_birth_date" | "no_ratio" | "no_scope" | "too_young" })[]; staff: ({ key: string; source: "scenario" | "staff"; id: null | number; name: string; category: "keine" | "leitung" | "paedagogisch"; sharePct: number; groupId: null | number; weeklyHours: null | number; fte: null | number; absentShare: number })[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/planning/forecast": {
    $get: { input: { query: { from?: string; months?: (string)[] | string; scenario?: (string)[] | string; includeOffers?: "0" | "1" } }; output: { rule: { label: string; state: null | "BB" | "BE" | "BW" | "BY" | "HB" | "HE" | "HH" | "MV" | "NI" | "NW" | "RP" | "SH" | "SL" | "SN" | "ST" | "TH"; custom: boolean; fullTimeHours: number; ageBands: ({ key: string; label: string; fromMonths: number; toMonths: null | number })[]; scopes: ({ key: string; label: string; above: number; upTo: null | number; baseScope?: string })[]; surcharges: ({ key: string; label: string })[] }; months: (GetPlanningDetailSummary)[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/planning/rule": {
    $delete: { input: {  }; output: { rule: DeletePlanningRuleRule; custom: false; problems: (string)[] }; outputFormat: "json"; status: ContentfulStatusCode };
    $get: { input: {  }; output: { rule: DeletePlanningRuleRule; custom: boolean; preset: DeletePlanningRuleRule; federalState: null | "BB" | "BE" | "BW" | "BY" | "HB" | "HE" | "HH" | "MV" | "NI" | "NW" | "RP" | "SH" | "SL" | "SN" | "ST" | "TH"; problems: (string)[] }; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { json: { state: null | string; label: string; asOf: null | string; fullTimeHours: number; scopes: ({ key: string; label: string; above: number; upTo: null | number; baseScope?: string })[]; ageBands: ({ key: string; label: string; fromMonths: number; toMonths: null | number })[]; childrenPerFte: { [key: string]: { [key: string]: null | number } }; surcharges: Surcharges; flags: ({ key: string; label: string; hint?: string })[]; leadershipChildrenPerFte: null | number; notes: (string)[]; sources: ({ label: string; url: string })[] } }; output: { rule: DeletePlanningRuleRule; custom: true; problems: (string)[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/planning/scenarios/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $patch: { input: { param: { id: string }; json: { name?: string; note?: null | string; changes?: Changes } }; output: PatchPlanningScenariosId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/planning/scenarios": {
    $get: { input: {  }; output: (PatchPlanningScenariosId)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { name: string; note?: null | string; changes: Changes } }; output: PatchPlanningScenariosId; outputFormat: "json"; status: 201 };
  };
  "/planning/staff/:id": {
    $put: { input: { param: { id: string }; json: { category: "keine" | "leitung" | "paedagogisch"; sharePct: number; note?: null | string } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/planning/staff": {
    $get: { input: {  }; output: ({ id: number; name: string; active: boolean; roles: (string)[]; category: "keine" | "leitung" | "paedagogisch"; sharePct: number; note: null | string; configured: boolean })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/projects/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $patch: { input: { param: { id: string }; json: { title?: string; description?: null | string; status?: "abgeschlossen" | "aktiv" | "archiviert"; audience?: PostAnnouncementsIdAckAudience } }; output: PatchProjectsId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/projects": {
    $get: { input: {  }; output: (PatchProjectsId)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { title: string; description?: null | string; audience?: PostAnnouncementsIdAckAudience; status?: "abgeschlossen" | "aktiv" | "archiviert" } }; output: PatchProjectsId; outputFormat: "json"; status: 201 };
  };
  "/reviews/:id/close-questionnaire": {
    $post: { input: { param: { id: string } }; output: PostReviewsIdCloseQuestionnaire; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/reviews/:id/close": {
    $post: { input: { param: { id: string } }; output: PostReviewsIdCloseQuestionnaire; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/reviews/:id/requests": {
    $post: { input: { param: { id: string }; json: { respondentRules?: PostAnnouncementsIdAckAudience; respondentIds?: (number)[] } }; output: PostReviewsIdCloseQuestionnaire; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/reviews/:id/share": {
    $post: { input: { param: { id: string } }; output: PostReviewsIdCloseQuestionnaire; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/reviews/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: { param: { id: string } }; output: PostReviewsIdCloseQuestionnaire; outputFormat: "json"; status: ContentfulStatusCode };
    $patch: { input: { param: { id: string }; json: { title?: string; dueDate?: null | string; meetingDate?: null | string; meetingTime?: null | string; location?: null | string; feedback?: null | string } }; output: PostReviewsIdCloseQuestionnaire; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/reviews/mine": {
    $get: { input: {  }; output: ({ self: null | { requestId: number; submittedAt: null | string; open: boolean }; id: number; title: string; meetingDate: null | string; meetingTime: null | string; location: null | string; feedback: null | string; feedbackSharedAt: null | string; closedAt: null | string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/reviews/questionnaires/:id": {
    $get: { input: { param: { id: string } }; output: { id: number; employeeName: string; isSelf: boolean; dueDate: null | string; open: boolean; submittedAt: null | string; questions: ({ id: number; kind: "skala" | "text"; text: string })[]; answers: { [key: string]: string } }; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { param: { id: string }; json: { answers: { [key: string]: string }; submit?: boolean } }; output: { ok: true; submitted: boolean }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/reviews/questionnaires": {
    $get: { input: {  }; output: ({ id: number; employeeName: string; isSelf: boolean; dueDate: null | string; submittedAt: null | string; open: boolean })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/reviews/questions": {
    $get: { input: {  }; output: GetReviewsQuestions; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { json: { questions: ({ text: string; selfText?: null | string; kind: "skala" | "text" })[] } }; output: GetReviewsQuestions; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/reviews": {
    $get: { input: {  }; output: ({ id: number; title: string; employeeId: number; employeeName: string; with360: boolean; withSelf: boolean; status: "abgeschlossen" | "auswertung" | "fragebogen" | "freigegeben"; statusLabel: string; dueDate: null | string; meetingDate: null | string; meetingTime: null | string; location: null | string; requests: number; submitted: number; selfSubmitted: boolean; createdAt: string })[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { employeeId: number; title: string; with360?: boolean; withSelf?: boolean; respondentRules?: PostAnnouncementsIdAckAudience; respondentIds?: (number)[]; dueDate?: null | string; meetingDate?: null | string; meetingTime?: null | string; location?: null | string } }; output: PostReviewsIdCloseQuestionnaire; outputFormat: "json"; status: 201 };
  };
  "/roles/:key": {
    $delete: { input: { param: { key: string } }; output: {}; outputFormat: "body"; status: 204 };
    $patch: { input: { param: { key: string }; json: { label: string } }; output: { key: string; label: string }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/roles": {
    $get: { input: {  }; output: ({ key: string; label: string; builtin: boolean; people: number })[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { key: string; label: string } }; output: { key: string; label: string }; outputFormat: "json"; status: 201 };
  };
  "/roster/helpers/:slotId/needed": {
    $post: { input: { param: { slotId: string }; json: { needed: boolean } }; output: PostRosterHelpersSlotIdNeeded; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/roster/template/:userId/:weekday": {
    $put: { input: { param: { userId: string; weekday: string }; json: PutRosterTemplateUserIdWeekday }; output: PutRosterTemplateUserIdWeekday2; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/roster/template": {
    $get: { input: {  }; output: { staff: Staff; shifts: PutRosterTemplateUserIdWeekday2 }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/roster/week/:weekStart/create": {
    $post: { input: { param: { weekStart: string } }; output: { weekStart: string; created: number }; outputFormat: "json"; status: 201 };
  };
  "/roster/week/:weekStart/publish": {
    $post: { input: { param: { weekStart: string }; json: { published: boolean } }; output: { weekStart: string; published: boolean }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/roster/week/:weekStart/shifts/:userId/:date": {
    $put: { input: { param: { weekStart: string; userId: string; date: string }; json: PutRosterTemplateUserIdWeekday }; output: ({ id: number; userId: number; date: string; start: string; end: string; note: null | string; groupId: null | number })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/roster/week/:weekStart": {
    $delete: { input: { param: { weekStart: string } }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: { param: { weekStart: string } }; output: { weekStart: string; days: (string)[]; status: "entwurf" | "veroeffentlicht" | "vorlage"; canEdit: boolean; staff: Staff; shifts: ({ id: null | number; userId: number; date: string; start: string; end: string; note: null | string; groupId: null | number })[]; absences: ({ userId: number; date: string; kind: "abwesend" } | { userId: number; date: string; kind: "beantragt" | "feiertag" | "frei" | "krank" | "schliesszeit" | "urlaub" | "urlaub_halb"; label?: string })[]; helpers: (PostRosterHelpersSlotIdNeeded)[]; hours: ({ userId: number; weeklyMinutes: null | number; targetMinutes: null | number; workedMinutes: null | number })[]; events: ({ id: string; kind: "aufgabe" | "dienst" | "elterndienst" | "feiertag" | "hospitation" | "schliesszeit" | "termin" | "urlaub"; title: string; startDate: string; endDate: string; allDay: boolean; startTime: null | string; endTime: null | string; location: null | string; groupIds: (number)[]; ref: null | { type: string; id: number } })[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/search": {
    $get: { input: { query: { q: string } }; output: ({ kind: "aufgabe" | "bewerbung" | "dienst" | "dokument" | "familie" | "kind" | "mitteilung" | "ordner" | "person" | "projekt" | "protokoll" | "stundenkonto" | "termin" | "wiki"; label: string; hits: ({ id: number; title: string; subtitle?: null | string; link: string })[]; more: boolean })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/settings/backup": {
    $get: { input: {  }; output: { configured: false; platform: boolean; status: Status; retention: Retention } | { configured: true; store: "local" | "memory" | "s3"; recipients: number; busy: boolean; status: Status; backups: ({ id: string; kind: string; createdAt: string; size: number; files: number; missingFiles: number })[]; listError: null | string; retention: Retention }; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: {  }; output: { id: string; files: number; missingFiles: number }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/settings/consent-kinds": {
    $get: { input: {  }; output: ({ key: string; label: string; hint: string; archived: boolean; answers: number })[]; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { json: { kinds: ({ key?: string; label: string; hint?: string; archived?: boolean })[] } }; output: ({ key: string; label: string; hint: string; archived: boolean; answers: number })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/settings/modules": {
    $put: { input: { json: { off: (string)[] } }; output: { off: ("akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki")[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/settings/permissions": {
    $delete: { input: {  }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: {  }; output: { modules: ({ label: "Anwesenheit & Meldungen"; description: "Tagesliste, Abwesenheits- und Abholmeldungen der Familien"; key: "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; on: boolean } | { label: "Belegung & Personal"; description: "Belegungsvorschau, Personalbedarf nach Betreuungsschlüssel, Szenarien"; key: "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; on: boolean } | { label: "Dienstplan"; description: "Dienstplan und Vorlage für das Team"; key: "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; on: boolean } | { label: "Dokumente"; description: "Ordner und Dokumente mit Versionen"; key: "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; on: boolean } | { label: "Familiendienste"; description: "Dienste, Tausch, Pflichtstunden; Anrechnung von Aufgaben"; key: "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; on: boolean } | { label: "Mitarbeitergespräche"; description: "Feedback an das Team, optional mit Fragebögen (360 Grad)"; key: "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; on: boolean } | { label: "Mitteilungen"; description: "Ankündigungen, Lesebestätigungen, Umfragen"; key: "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; on: boolean } | { label: "Personalgewinnung"; description: "Stellen ausschreiben, Bewerbungen von Fachkräften, Gespräche, Einstellung"; key: "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; on: boolean } | { label: "Platzvergabe"; description: "Bewerbungsformular, Bewerbungen, Hospitationen, Platzplanung"; key: "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; on: boolean } | { label: "Projekte & Aufgaben"; description: "Aufgaben-Board, Projekte, Anschaffungen"; key: "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; on: boolean } | { label: "Termine"; description: "Termine und Ausflüge im Kalender"; key: "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; on: boolean } | { label: "Urlaub"; description: "Urlaubsanträge, Urlaubskonten, Schließzeiten, Teamkalender"; key: "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; on: boolean } | { label: "Vereinsmitglieder"; description: "Mitglieder des Trägervereins"; key: "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; on: boolean } | { label: "Wiki"; description: "Gemeinsames Wissen: Abläufe, Checklisten, Einarbeitung"; key: "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; on: boolean })[]; permissions: ({ label: string; module: null | "akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki"; key: "admissions.manage" | "announcements.create" | "announcements.send" | "announcements.view" | "attendance.record" | "attendance.report" | "attendance.view" | "audit.view" | "calendar.view" | "children.own" | "comments.moderate" | "data.export" | "documents.manage" | "documents.personnel" | "documents.upload" | "documents.view" | "duties.manage" | "duties.view" | "events.create" | "events.manage" | "families.manage" | "families.view" | "groups.manage" | "health.manage" | "health.view" | "hiring.manage" | "import.run" | "members.manage" | "planning.view" | "purchases.approve" | "reviews.manage" | "reviews.own" | "roster.edit" | "roster.view" | "settings.manage" | "tasks.create" | "tasks.manage" | "users.manage" | "vacation.calendar" | "vacation.decide" | "vacation.manage" | "vacation.request" | "vacation.viewAll" | "wiki.edit" | "wiki.manage" | "wiki.view" })[]; roles: ({ key: string; label: string })[]; customized: boolean; matrix: { [key: string]: (string)[] }; defaults: { [key: string]: GetAuthMePermissions }; locked: { [key: string]: GetAuthMePermissions } }; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { json: { matrix: { [key: string]: GetAuthMePermissions } } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/settings": {
    $get: { input: {  }; output: { rosterVisibleToGuardians: boolean; leitungDecidesVacation: boolean; attendanceRetentionMonths: number; reportDetailsRetentionMonths: number; dutyHoursPerYear: number; federalState: null | "BB" | "BE" | "BW" | "BY" | "HB" | "HE" | "HH" | "MV" | "NI" | "NW" | "RP" | "SH" | "SL" | "SN" | "ST" | "TH"; timeTrackingMode: "off" | "overtime_only" | "work_times"; timeTrackingRequired: boolean; kitaYearStartMonth: number; admissionsOpen: boolean; admissionsRetentionMonths: number; hiringUnsolicited: boolean; hiringRetentionMonths: number; hiringPoolMonths: number; healthRetentionMonths: number; sickRetentionMonths: number; reviews360: boolean; reviewRetentionMonths: number; consentKinds: ({ key: string; label: string; hint: string; archived?: boolean })[] | null; documentTypes: DocumentTypes; onboardingTemplate?: GetHiringOnboardingTemplate | null; modulesOff: ("akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki")[]; rolePermissions?: null | { [key: string]: (string)[] }; setupChecklist?: SetupChecklist; staffingRule?: null | DeletePlanningRuleRule; helloPage: HelloPage; importMappings?: { [key: string]: { [key: string]: string } }; subscription?: Subscription }; outputFormat: "json"; status: ContentfulStatusCode };
    $patch: { input: { json: { rosterVisibleToGuardians?: boolean; leitungDecidesVacation?: boolean; attendanceRetentionMonths?: number; reportDetailsRetentionMonths?: number; dutyHoursPerYear?: number; kitaYearStartMonth?: number; federalState?: null | "BB" | "BE" | "BW" | "BY" | "HB" | "HE" | "HH" | "MV" | "NI" | "NW" | "RP" | "SH" | "SL" | "SN" | "ST" | "TH"; timeTrackingMode?: "off" | "overtime_only" | "work_times"; timeTrackingRequired?: boolean; admissionsOpen?: boolean; admissionsRetentionMonths?: number; healthRetentionMonths?: number; sickRetentionMonths?: number; reviews360?: boolean; hiringUnsolicited?: boolean; hiringRetentionMonths?: number; hiringPoolMonths?: number; reviewRetentionMonths?: number; helloPage?: HelloPage } }; output: { rosterVisibleToGuardians: boolean; leitungDecidesVacation: boolean; attendanceRetentionMonths: number; reportDetailsRetentionMonths: number; dutyHoursPerYear: number; federalState: null | "BB" | "BE" | "BW" | "BY" | "HB" | "HE" | "HH" | "MV" | "NI" | "NW" | "RP" | "SH" | "SL" | "SN" | "ST" | "TH"; timeTrackingMode: "off" | "overtime_only" | "work_times"; timeTrackingRequired: boolean; kitaYearStartMonth: number; admissionsOpen: boolean; admissionsRetentionMonths: number; hiringUnsolicited: boolean; hiringRetentionMonths: number; hiringPoolMonths: number; healthRetentionMonths: number; sickRetentionMonths: number; reviews360: boolean; reviewRetentionMonths: number; consentKinds: ({ key: string; label: string; hint: string; archived?: boolean })[] | null; documentTypes: DocumentTypes; onboardingTemplate: GetHiringOnboardingTemplate | null; modulesOff: ("akquise" | "anwesenheit" | "aufgaben" | "dienstplan" | "dokumente" | "elterndienste" | "gespraeche" | "mitglieder" | "mitteilungen" | "personal" | "planung" | "termine" | "urlaub" | "wiki")[]; rolePermissions: null | { [key: string]: (string)[] }; setupChecklist: SetupChecklist; staffingRule: null | DeletePlanningRuleRule; helloPage: HelloPage; importMappings: { [key: string]: { [key: string]: string } }; subscription?: Subscription }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/setup": {
    $get: { input: { query: { token?: string } }; output: { open: boolean; prefill: { kitaName?: string; name?: string; email?: string } } | { open: boolean }; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { token: string; name: string; email: string; password: string; kitaName?: string } }; output: { ok: true }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/subjects/:id/attachments": {
    $get: { input: { param: { id: string } }; output: { canAdd: boolean; attachments: GetSubjectsIdAttachmentsAttachments }; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { param: { id: string }; json: { fileIds: (number)[] } }; output: GetSubjectsIdAttachmentsAttachments; outputFormat: "json"; status: 201 };
  };
  "/subjects/:id/comments": {
    $get: { input: { param: { id: string } }; output: { watching: boolean; muted: boolean; canComment: boolean; comments: GetSubjectsIdCommentsComments }; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { param: { id: string }; json: { body: string; parentId?: null | number } }; output: GetSubjectsIdCommentsComments; outputFormat: "json"; status: 201 };
  };
  "/subjects/:id/watch": {
    $put: { input: { param: { id: string }; json: { watching: boolean } }; output: { watching: boolean; muted: boolean }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/subjects/attachments/:id": {
    $delete: { input: { param: { id: string } }; output: GetSubjectsIdAttachmentsAttachments; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/subjects/comments/:id": {
    $delete: { input: { param: { id: string } }; output: GetSubjectsIdCommentsComments; outputFormat: "json"; status: ContentfulStatusCode };
    $patch: { input: { param: { id: string }; json: { body: string } }; output: GetSubjectsIdCommentsComments; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/subscription/refresh": {
    $post: { input: {  }; output: Subscription; outputFormat: "json"; status: 200 };
  };
  "/subscription/session": {
    $post: { input: {  }; output: { url: string }; outputFormat: "json"; status: 200 };
  };
  "/tasks/:id/assignees": {
    $put: { input: { param: { id: string }; json: { userIds: (number)[] } }; output: PutTasksIdAssignees; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/tasks/:id/credit": {
    $post: { input: { param: { id: string }; json: { userId: number; minutes: number; date?: string } }; output: { ok: true; familyId: number }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/tasks/:id/credits": {
    $get: { input: { param: { id: string } }; output: ({ id: number; familyId: number; date: string; minutes: number; note: string; taskId: null | number; createdBy: null | number; createdAt: string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/tasks/:id/purchase/decide": {
    $post: { input: { param: { id: string }; json: { approval: "abgelehnt" | "freigegeben" | "offen"; note?: null | string } }; output: PutTasksIdAssignees; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/tasks/:id/purchase": {
    $put: { input: { param: { id: string }; json: PutTasksIdPurchase }; output: PutTasksIdAssignees; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/tasks/:id/take": {
    $delete: { input: { param: { id: string } }; output: null | PutTasksIdAssignees; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { param: { id: string } }; output: PutTasksIdAssignees; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/tasks/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: { param: { id: string } }; output: PutTasksIdAssignees; outputFormat: "json"; status: ContentfulStatusCode };
    $patch: { input: { param: { id: string }; json: { title?: string; description?: null | string; category?: "anschaffung" | "garten" | "organisation" | "putzen" | "reparatur" | "sonstiges"; priority?: "hoch" | "niedrig" | "normal"; dueDate?: null | string; groupId?: null | number; room?: null | string; helpWanted?: boolean; projectId?: null | number; audience?: PostAnnouncementsIdAckAudience; status?: "erledigt" | "in_arbeit" | "offen"; sortOrder?: number } }; output: PutTasksIdAssignees; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/tasks/people": {
    $get: { input: {  }; output: ({ id: number; name: string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/tasks": {
    $get: { input: {  }; output: (PutTasksIdAssignees)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { title: string; description?: null | string; category?: "anschaffung" | "garten" | "organisation" | "putzen" | "reparatur" | "sonstiges"; priority?: "hoch" | "niedrig" | "normal"; dueDate?: null | string; groupId?: null | number; room?: null | string; helpWanted?: boolean; projectId?: null | number; audience?: PostAnnouncementsIdAckAudience; assigneeIds?: (number)[]; purchase?: null | PutTasksIdPurchase } }; output: PutTasksIdAssignees; outputFormat: "json"; status: 201 };
  };
  "/users/:id/invite": {
    $post: { input: { param: { id: string } }; output: { expiresAt: string }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/users/:id/roles": {
    $put: { input: { param: { id: string }; json: { roles?: (string)[] } }; output: PutUsersIdRoles; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/users/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: { param: { id: string } }; output: PutUsersIdRoles; outputFormat: "json"; status: ContentfulStatusCode };
    $patch: { input: { param: { id: string }; json: { email?: string; name?: string; active?: boolean; password?: string } }; output: null | PutUsersIdRoles; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/users": {
    $get: { input: {  }; output: ({ id: number; email: string; name: string; active: boolean; createdAt: string; hasLogin: boolean; invitation: null | { sentAt: string; expiresAt: string; expired: boolean }; roles: (string)[] })[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { email: string; name: string; password?: string; roles?: (string)[]; invite?: boolean } }; output: PutUsersIdRoles; outputFormat: "json"; status: 201 };
  };
  "/vacation/balance": {
    $get: { input: { query: { year?: (string)[] | string; userId?: (string)[] | string } }; output: GetVacationBalance; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/calendar": {
    $get: { input: { query: { from: string; to: string } }; output: ({ id: number; kind: "absent" | "child_sick" | "overtime_off" | "sick" | "vacation"; userId: number; userName: string; startDate: string; endDate: string; startHalf: boolean; endHalf: boolean; status: "abgelehnt" | "beantragt" | "genehmigt" | "storniert"; days: number })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/closures/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
  };
  "/vacation/closures": {
    $get: { input: { query: { year?: (string)[] | string } }; output: ({ id: number; startDate: string; endDate: string; name: string; days: number })[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { startDate: string; endDate: string; name: string } }; output: { days: number; endDate: string; id: number; name: string; startDate: string }; outputFormat: "json"; status: 201 };
  };
  "/vacation/entitlements/:userId/:year": {
    $put: { input: { param: { userId: string; year: string }; json: { days: number; carriedOver?: number } }; output: GetVacationBalance; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/entitlements": {
    $get: { input: { query: { year: (string)[] | string } }; output: ({ userId: number; year: number; entitlementSet: boolean; entitlement: number; carriedOver: number; total: number; closureDays: number; taken: number; pending: number; sickCredit: number; remaining: number; available: number; userName: string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/holidays/:date": {
    $delete: { input: { param: { date: string } }; output: {}; outputFormat: "body"; status: 204 };
    $put: { input: { param: { date: string }; json: { name: string } }; output: { date: string; name: string; source: "manual" | "state" }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/holidays/restore": {
    $post: { input: { json: { year: unknown } }; output: ({ date: string; name: string; source: "manual" | "state" })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/holidays": {
    $get: { input: { query: { year?: (string)[] | string } }; output: ({ date: string; name: string; source: "manual" | "state" })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/overtime/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
  };
  "/vacation/overtime/staff": {
    $get: { input: {  }; output: ({ userId: number; mode: "off" | "overtime_only" | "work_times"; required: boolean; weeklyHoursSet: boolean; bookedMinutes: number; loggedMinutes: number; daysWithoutTarget: number; takenOffMinutes: number; pendingOffMinutes: number; balance: number; available: number; userName: string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/overtime": {
    $get: { input: { query: { userId?: (string)[] | string } }; output: { userId: number; mode: "off" | "overtime_only" | "work_times"; required: boolean; weeklyHoursSet: boolean; bookedMinutes: number; loggedMinutes: number; daysWithoutTarget: number; takenOffMinutes: number; pendingOffMinutes: number; balance: number; available: number; entries: ({ id: number; userId: number; date: string; minutes: number; note: null | string; createdBy: null | number; createdAt: string; createdByName: null | string })[] }; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { userId?: number; date: string; minutes: number; note?: string } }; output: { createdAt: string; createdBy: null | number; date: string; id: number; minutes: number; note: null | string; userId: number }; outputFormat: "json"; status: 201 };
  };
  "/vacation/requests/:id/cancel": {
    $post: { input: { param: { id: string } }; output: PostVacationRequestsIdCancel; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/requests/:id/decide": {
    $post: { input: { param: { id: string }; json: { decision: "abgelehnt" | "genehmigt"; note?: string } }; output: PostVacationRequestsIdCancel; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/requests/:id/overlaps": {
    $get: { input: { param: { id: string } }; output: { pending: GetVacationRequestsIdOverlapsPending; approved: GetVacationRequestsIdOverlapsPending }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/requests": {
    $get: { input: { query: { year?: (string)[] | string; userId?: (string)[] | string; status?: "abgelehnt" | "beantragt" | "genehmigt" | "storniert" } }; output: (PostVacationRequestsIdCancel)[]; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { startDate: string; endDate: string; startHalf?: boolean; endHalf?: boolean; comment?: string; userId?: number; approve?: boolean; kind?: "overtime_off" | "vacation" } }; output: PostVacationRequestsIdCancel; outputFormat: "json"; status: 201 };
  };
  "/vacation/schedules/:userId/:validFrom": {
    $delete: { input: { param: { userId: string; validFrom: string } }; output: ({ validFrom: string; weekdays: (number)[]; weeklyMinutes?: null | number })[]; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { param: { userId: string; validFrom: string }; json: { weekdays: (number)[]; weeklyHours?: null | number } }; output: ({ validFrom: string; weekdays: (number)[]; weeklyMinutes?: null | number })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/schedules/:userId": {
    $get: { input: { param: { userId: string } }; output: ({ validFrom: string; weekdays: (number)[]; weeklyMinutes?: null | number })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/sick/:id": {
    $patch: { input: { param: { id: string }; json: { endDate?: string; sickNote?: boolean } }; output: PatchVacationSickId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/sick/overview": {
    $get: { input: {  }; output: { today: (PatchVacationSickId)[]; upcoming: (PatchVacationSickId)[]; missingSickNote: (PatchVacationSickId)[]; perPerson: ({ userId: number; userName: string; sickDays: number; childSickDays: number; reports: number })[] }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/sick": {
    $get: { input: { query: { userId?: (string)[] | string; year?: (string)[] | string } }; output: { year: number; entries: (PatchVacationSickId)[]; current: null | PatchVacationSickId; sickDays: number; childSickDays: number }; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { userId?: number; kind?: "child_sick" | "sick"; startDate?: string; endDate?: string; comment?: string } }; output: PatchVacationSickId; outputFormat: "json"; status: 201 };
  };
  "/vacation/staff/:userId/groups/:groupId": {
    $delete: { input: { param: { userId: string; groupId: string } }; output: DeleteVacationStaffUserIdGroupsGroupId; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { param: { userId: string; groupId: string }; json: { kind?: "springer" | "stamm"; validFrom?: null | string; validTo?: null | string } }; output: DeleteVacationStaffUserIdGroupsGroupId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/staff": {
    $get: { input: {  }; output: ({ id: number; name: string; schedules: ({ validFrom: string; weekdays: (number)[]; weeklyMinutes?: null | number })[]; groups: ({ groupId: number; kind: "springer" | "stamm"; validFrom: null | string; validTo: null | string })[] })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/time/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $patch: { input: { param: { id: string }; json: { start: string; end: string; note?: null | string } }; output: PatchVacationTimeId; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/vacation/time": {
    $get: { input: { query: { userId?: (string)[] | string; from: (string)[] | string; to: (string)[] | string } }; output: { days: ({ date: string; target: null | number; worked: number; diff: null | number; absence: null | { kind: "beantragt" | "feiertag" | "frei" | "krank" | "schliesszeit" | "urlaub" | "urlaub_halb"; label: null | string }; missing: boolean })[]; entries: ({ id: number; userId: number; date: string; start: string; end: string; note: null | string; createdBy: null | number; createdAt: string })[] }; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { date: string; start: string; end: string; note?: string; userId?: number } }; output: PatchVacationTimeId; outputFormat: "json"; status: 201 };
  };
  "/wiki/:id/editing": {
    $post: { input: { param: { id: string }; json: { active?: boolean } }; output: { editingBy: ({ id: number; name: string })[]; version: number }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/wiki/:id/images": {
    $post: { input: { param: { id: string }; json: { fileId: number } }; output: PostFiles; outputFormat: "json"; status: 201 };
  };
  "/wiki/:id/move": {
    $post: { input: { param: { id: string }; json: { parentId: null | number; beforeId?: null | number } }; output: PostWikiIdMove; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/wiki/:id/restore": {
    $post: { input: { param: { id: string }; json: { version: number; baseVersion: number } }; output: PostWikiIdMove; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/wiki/:id/revisions/:version": {
    $get: { input: { param: { id: string; version: string } }; output: { version: number; title: string; body: string; summary: null | string; createdAt: string; authorName: null | string }; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/wiki/:id/revisions": {
    $get: { input: { param: { id: string } }; output: ({ version: number; title: string; summary: null | string; createdAt: string; authorName: null | string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/wiki/:id/settings": {
    $patch: { input: { param: { id: string }; json: { parentId?: null | number; sortOrder?: number; audience?: PostAnnouncementsIdAckAudience; editAudience?: PostAnnouncementsIdAckAudience; isTemplate?: boolean } }; output: PostWikiIdMove; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/wiki/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
    $get: { input: { param: { id: string } }; output: PostWikiIdMove; outputFormat: "json"; status: ContentfulStatusCode };
    $put: { input: { param: { id: string }; json: { title: string; body: string; baseVersion: number; summary?: null | string; autosave?: boolean } }; output: PostWikiIdMove; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/wiki/media/:fileId": {
    $delete: { input: { param: { fileId: string } }; output: {}; outputFormat: "body"; status: 204 };
  };
  "/wiki/media": {
    $get: { input: {  }; output: ({ id: number; name: string; contentType: string; size: number; createdAt: string; encrypted: boolean; url: string; uploadedByName: null | string; pages: ({ id: number; title: string; inUse: boolean })[]; inUse: boolean })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/wiki/link-labels": {
    $post: { input: { json: { links: (string)[] } }; output: ({ target: string; title: string; link: string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/wiki/trash": {
    $get: { input: {  }; output: ({ id: number; title: string; parentTitle: null | string; deletedAt: string; deletedByName: null | string; keptUntil: string })[]; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/wiki/trash/:id": {
    $delete: { input: { param: { id: string } }; output: {}; outputFormat: "body"; status: 204 };
  };
  "/wiki/trash/:id/restore": {
    $post: { input: { param: { id: string } }; output: PostWikiIdMove; outputFormat: "json"; status: ContentfulStatusCode };
  };
  "/wiki": {
    $get: { input: {  }; output: { canCreateTop: boolean; pages: ({ id: number; parentId: null | number; title: string; sortOrder: number; updatedAt: string; restricted: boolean; isTemplate: boolean; canEdit: boolean })[] }; outputFormat: "json"; status: ContentfulStatusCode };
    $post: { input: { json: { parentId?: null | number; title: string; body?: string; audience?: PostAnnouncementsIdAckAudience; editAudience?: PostAnnouncementsIdAckAudience } }; output: PostWikiIdMove; outputFormat: "json"; status: 201 };
  };
};

export type ApiType = Hono<BlankEnv, ApiSchema, '/'>;
