import { mutateStaffApplicationWorkflow } from '../../../../utils/staff-application-workflow-mutation';

export default defineEventHandler(event => mutateStaffApplicationWorkflow(event, 'status-correction'));
