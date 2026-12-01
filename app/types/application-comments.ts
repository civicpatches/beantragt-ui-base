export interface Comment {
    id: string
    uuid?: string
    body: string
    authorRole: 'citizen' | 'staff'
    visibility?: 'public' | 'internal'
    createdAt: string
    attachments?: { id?: string, url?: string, filename: string, size?: number }[]
}

/** What the server did with the message: the parent refreshes the case when its status moved. */
export interface CommentAddedResult {
    visibility: 'public' | 'internal'
    attachmentCount: number
    /** `true` when sending moved the application to the request-info status; `null` when the answer did not say. */
    statusChanged: boolean | null
}
