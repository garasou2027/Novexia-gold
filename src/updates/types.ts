export type UpdateChannel = 'web' | 'apk';

export type UpdateStatus = 'ACTIVE' | 'DISABLED' | 'ROLLED_BACK';

export interface WebReleaseDto {
  version: string;
  buildNumber: number;
  releaseNotes: string;
  minSupportedVersion: string;
  status: UpdateStatus;
  mandatory: boolean;
  publishedAtUtc: string;
  publishedBy: string;
  rollbackTargetVersion: string | null;
}

export interface ApkReleaseDto {
  version: string;
  versionCode: number;
  releaseNotes: string;
  minSupportedVersion: string;
  downloadUrl: string;
  fileName: string;
  sha256Signature: string;
  packageNameHint: string;
  status: UpdateStatus;
  mandatory: boolean;
  publishedAtUtc: string;
  publishedBy: string;
}

export interface UpdateAdoptionRecordDto {
  version: string;
  channel: UpdateChannel;
  deviceCount: number;
  lastSeenAtUtc: string;
}

export interface UpdateNotificationDto {
  id: string;
  channel: UpdateChannel | 'all';
  version: string;
  title: string;
  message: string;
  createdAtUtc: string;
  createdBy: string;
}

export interface PublicUpdateManifestDto {
  serverTimeUtc: string;
  activeWeb: WebReleaseDto;
  activeApk: ApkReleaseDto;
  previousStableWebVersion: string | null;
  latestNotification: UpdateNotificationDto | null;
  updatePolicyNote: string;
  apkSecurityNote: string;
}

export interface AdminUpdateOverviewDto {
  activeWeb: WebReleaseDto;
  activeApk: ApkReleaseDto;
  webHistory: WebReleaseDto[];
  apkHistory: ApkReleaseDto[];
  adoption: UpdateAdoptionRecordDto[];
  notifications: UpdateNotificationDto[];
}

export interface ClientUpdateCheckResult {
  installedVersion: string;
  latestVersion: string;
  minSupportedVersion: string;
  updateAvailable: boolean;
  forceUpdateRequired: boolean;
  disabledOrRolledBack: boolean;
  releaseNotes: string;
  channel: UpdateChannel;
}
