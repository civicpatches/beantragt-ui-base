import { mutateStaffApplicationAssignment } from '../../../../utils/staff-application-assignment-mutation';

export default defineEventHandler(event => mutateStaffApplicationAssignment(event, 'delegation'));
