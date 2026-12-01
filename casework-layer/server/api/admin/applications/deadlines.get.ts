import { setPrivateNoStore } from '~~/server/utils/request-security';
import { resolveRequiredAdminWorkspace } from '~~/casework-layer/server/utils/admin-workspace';
import { staffWorkspaceParams } from '~~/casework-layer/server/utils/staff-applications';

interface StaffDeadlineApplication {
    id: string
    referenceNumber: string
    referenceNumberIsFallback: boolean
    dueDate?: string
    form: { id?: string, title: string }
    status: {
        id?: string
        code: string
        label?: string
        color?: string
        isTerminal?: boolean
        semanticFlags: string[]
    }
}

interface StaffDeadlinePage {
    data: StaffDeadlineApplication[]
    meta: {
        page: { hasMore: boolean, nextOffset?: number }
    }
}

type DeadlineBucket = 'overdue' | 'today' | 'soon';

interface DeadlineReminder {
    id: string
    referenceNumber: string | null
    formLabel: string
    statusKey: string
    statusLabel: string
    statusColor: string | null
    dueDate: string
    bucket: DeadlineBucket
    daysDelta: number
}

const APPLICATION_PAGE_CAP = 500;
const PAGE_LIMIT = 100;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;
const DEFAULT_HORIZON_DAYS = 7;
const MAX_HORIZON_DAYS = 30;
const REPORT_TIME_ZONE = 'Europe/Berlin';
const COMPLETED_FLAGS = new Set(['approved', 'rejected', 'closed', 'withdrawn']);

function stringValue(value: unknown): string | null {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function integerQueryValue(value: unknown, fallback: number, min: number, max: number): number {
    const raw = Array.isArray(value) ? value[0] : value;
    const parsed = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : NaN;
    if (!Number.isInteger(parsed)) return fallback;
    return Math.max(min, Math.min(max, parsed));
}

function dateOnlyValue(value: unknown): string | null {
    const raw = stringValue(value);
    if (!raw || !/^\d{4}-\d{2}-\d{2}$/u.test(raw)) return null;
    const timestamp = Date.parse(`${raw}T00:00:00Z`);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== raw) {
        return null;
    }
    return raw;
}

function zonedDayKey(date: Date, timeZone: string): string {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(date);
    const values = new Map(parts.map(part => [part.type, part.value]));
    return `${values.get('year')}-${values.get('month')}-${values.get('day')}`;
}

function addDays(dayKey: string, days: number): string {
    const timestamp = Date.parse(`${dayKey}T00:00:00Z`);
    return new Date(timestamp + days * 86_400_000).toISOString().slice(0, 10);
}

function daysBetween(fromDay: string, toDay: string): number {
    const from = Date.parse(`${fromDay}T00:00:00Z`);
    const to = Date.parse(`${toDay}T00:00:00Z`);
    return Math.round((to - from) / 86_400_000);
}

function reminderFromApplication(item: StaffDeadlineApplication, todayKey: string): DeadlineReminder | null {
    const { form, status } = item;
    const dueDate = dateOnlyValue(item.dueDate);
    if (!dueDate || status.isTerminal || status.semanticFlags.some(flag => COMPLETED_FLAGS.has(flag))) return null;

    const statusId = status.id || 'unknown';
    const statusLabel = stringValue(status.label);
    const daysDelta = daysBetween(todayKey, dueDate);
    const bucket: DeadlineBucket = daysDelta < 0 ? 'overdue' : daysDelta === 0 ? 'today' : 'soon';

    return {
        id: item.id,
        referenceNumber: item.referenceNumberIsFallback ? null : stringValue(item.referenceNumber),
        formLabel: form.id ? stringValue(form.title) || form.id : 'unknown',
        statusKey: stringValue(status.code) || statusLabel || statusId,
        statusLabel: statusLabel || statusId,
        statusColor: stringValue(status.color),
        dueDate,
        bucket,
        daysDelta
    };
}

export default defineEventHandler(async (event) => {
    await requireStaff(event);
    setPrivateNoStore(event);

    const query = getQuery(event);
    const workspace = await resolveRequiredAdminWorkspace(event);
    const horizonDays = integerQueryValue(query.horizonDays, DEFAULT_HORIZON_DAYS, 0, MAX_HORIZON_DAYS);
    const limit = integerQueryValue(query.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
    const todayKey = zonedDayKey(new Date(), REPORT_TIME_ZONE);
    const horizonKey = addDays(todayKey, horizonDays);

    const apiQuery = staffWorkspaceParams(workspace);
    apiQuery.set('sort', 'dueDate');
    apiQuery.set('dueBefore', horizonKey);

    try {
        const reminders: DeadlineReminder[] = [];
        let offset = 0;
        let fetched = 0;
        let truncated = false;

        while (fetched < APPLICATION_PAGE_CAP) {
            apiQuery.set('limit', String(Math.min(PAGE_LIMIT, APPLICATION_PAGE_CAP - fetched)));
            apiQuery.set('offset', String(offset));
            const { data, meta: { page } } = await drupalSessionFetch<StaffDeadlinePage>(
                event,
                `/api/v1/staff/applications?${apiQuery}`,
                { json: true }
            );

            fetched += data.length;
            for (const item of data) {
                const reminder = reminderFromApplication(item, todayKey);
                if (reminder) {
                    reminders.push(reminder);
                }
            }

            if (!page.hasMore || data.length === 0) break;
            truncated = fetched >= APPLICATION_PAGE_CAP;
            offset = page.nextOffset ?? offset + data.length;
        }

        reminders.sort((a, b) =>
            a.dueDate.localeCompare(b.dueDate)
            || (a.referenceNumber || '').localeCompare(b.referenceNumber || '')
            || a.id.localeCompare(b.id)
        );

        return {
            data: reminders.slice(0, limit),
            meta: {
                count: Math.min(reminders.length, limit),
                total: reminders.length,
                truncated,
                horizonDays,
                limit,
                today: todayKey,
                horizonDate: horizonKey,
                scope: {
                    jurisdictionSlug: workspace.jurisdictionSlug,
                    organisationSlug: workspace.organisationSlug || null
                }
            }
        };
    } catch (e: unknown) {
        const status = (e as { statusCode?: number })?.statusCode || 500;
        throw createSafeError({
            statusCode: status,
            message: 'errors.admin.applicationsLoadFailed',
            data: { code: 'errors.admin.applicationsLoadFailed' }
        });
    }
});
