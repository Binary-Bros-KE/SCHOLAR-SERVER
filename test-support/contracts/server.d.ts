export type SchoolRole = 'owner' | 'admin' | 'staff' | 'viewer';
export type AssignableSchoolRole = Exclude<SchoolRole, 'owner'>;

export interface LoginRequest { email: string; password: string }
export interface SessionResponse { accessToken: string; expiresAt: string; tokenType: 'Bearer' }
export interface SchoolMembership { schoolId: string; name: string; role: SchoolRole }
export interface MeResponse {
  user: { id: string; email: string; name: string };
  schools: SchoolMembership[];
}
export interface InvitationRequest { email: string; role: AssignableSchoolRole }
export interface InvitationResponse { id: string; invitationToken: string; expiresAt: string }
export interface AcceptInvitationRequest { invitationToken: string; name: string; password: string }
export interface AcceptInvitationResponse { userId: string; schoolId: string; role: AssignableSchoolRole }
export interface RegisterDeviceRequest { deviceId: string; name: string }
export interface DeviceRegistration { deviceId: string; schoolId: string; deviceToken: string }
export interface ApiFailure { error: string }
