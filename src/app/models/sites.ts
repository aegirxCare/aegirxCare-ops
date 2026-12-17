export interface SiteDependency {
  name: string;
  repoUrl: string;
  healthUrl?: string;
  sonarProjectKey?: string;
}

export default interface Site {
  id: string;
  name: string;
  statut: string;
  sonarUrl?: string;
  dependencies: SiteDependency[];
}
