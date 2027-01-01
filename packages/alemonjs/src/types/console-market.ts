export type Listing = {
  id: string;
  name: string;
  description: string;
  ownerLogin: string;
  subtype: string;
  repositoryUrl: string;
  packageName?: string;
  installMode: 'git' | 'npm';
};
export type Release = { epoch?: string; mode?: string; dir: string; version: string; revision: string; time: number };
export type Managed = {
  id: string;
  name: string;
  source: string;
  active: Release;
  previous?: Release;
  older?: Release[];
  localBranch?: string;
  original?: string;
};
