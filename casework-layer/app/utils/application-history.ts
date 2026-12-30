/** One line of the case history: metadata only, never a submitted value or a reason. */
export interface ApplicationHistoryEntry {
    kind: 'status_changed' | 'data_edited'
    timestamp: string
    /** Staff by name, applicants and automatic steps by role only. */
    author: { role: 'staff' | 'applicant' | 'system', name?: string } | null
    /** Name and colour of the status that was set. */
    label?: string
    color?: string
}
