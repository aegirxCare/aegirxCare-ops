import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, catchError, forkJoin, map, of, timeout } from 'rxjs';
import { SiteDependency } from '../models/sites';

export type HealthState = 'loading' | 'up' | 'down' | 'none';
export type SonarGateState = 'loading' | 'ok' | 'error' | 'unavailable' | 'none';

export interface RepoRefOption {
  id: string;
  type: 'branch' | 'pr';
  value: string;
  label: string;
  githubUrl: string;
  sonarDashboardUrl?: string | null;
  sonarGate?: SonarGateState;
}

export interface SonarStatus {
  gate: SonarGateState;
  coverage: number | null;
  bugs: number | null;
  vulnerabilities: number | null;
  codeSmells: number | null;
  tests: number | null;
  dashboardUrl: string | null;
}

export interface DependencyCheckResult {
  name: string;
  repoUrl: string;
  healthUrl?: string;
  sonarProjectKey?: string;
  health: HealthState;
  sonar: SonarStatus;
  refs: RepoRefOption[];
  selectedRefId: string;
}

interface SonarQualityGateResponse {
  projectStatus?: {
    status?: string;
  };
}

interface SonarMeasuresResponse {
  component?: {
    measures?: { metric: string; value?: string }[];
  };
}

interface SonarBranchesResponse {
  branches?: {
    name: string;
    isMain?: boolean;
    status?: { qualityGateStatus?: string };
  }[];
}

interface SonarPullRequestsResponse {
  pullRequests?: {
    key: string;
    title?: string;
    branch: string;
    status?: { qualityGateStatus?: string };
    url?: string;
  }[];
}

interface GitHubBranchResponse {
  name: string;
}

interface GitHubPullResponse {
  number: number;
  title: string;
  html_url: string;
  head: { ref: string };
}

const REQUEST_TIMEOUT_MS = 4000;

@Injectable({ providedIn: 'root' })
export class MonitoringService {
  private readonly http = inject(HttpClient);

  checkDependency(dep: SiteDependency, sonarBaseUrl?: string): Observable<DependencyCheckResult> {
    const defaultRef: RepoRefOption = {
      id: 'branch:main',
      type: 'branch',
      value: 'main',
      label: 'main',
      githubUrl: dep.repoUrl,
    };

    return forkJoin({
      health: this.checkHealth(dep.healthUrl),
      sonar: this.checkSonar(sonarBaseUrl, dep.sonarProjectKey, { type: 'branch', value: 'main' }),
      refs: this.fetchAllRefs(dep.repoUrl, sonarBaseUrl, dep.sonarProjectKey, defaultRef),
    }).pipe(
      map(({ health, sonar, refs }) => ({
        name: dep.name,
        repoUrl: dep.repoUrl,
        healthUrl: dep.healthUrl,
        sonarProjectKey: dep.sonarProjectKey,
        health,
        sonar,
        refs,
        selectedRefId: refs[0]?.id ?? defaultRef.id,
      })),
    );
  }

  checkHealth(healthUrl?: string): Observable<HealthState> {
    if (!healthUrl?.trim()) {
      return of('none');
    }

    return this.http.get(healthUrl, { observe: 'response', responseType: 'text' }).pipe(
      timeout(REQUEST_TIMEOUT_MS),
      map((res) => (res.status >= 200 && res.status < 400 ? 'up' : 'down')),
      catchError(() => of<HealthState>('down')),
    );
  }

  checkSonar(
    sonarBaseUrl?: string,
    projectKey?: string,
    ref?: { type: 'branch' | 'pr'; value: string },
  ): Observable<SonarStatus> {
    const cleanBase = sonarBaseUrl?.trim().replace(/\/+$/, '');
    const cleanKey = projectKey?.trim();

    if (!cleanBase || !cleanKey) {
      return of(this.emptySonar('none', null));
    }

    const encodedKey = encodeURIComponent(cleanKey);
    const apiBase = this.resolveSonarApiBase(cleanBase);
    const refQuery =
      ref?.type === 'pr'
        ? `&pullRequest=${encodeURIComponent(ref.value)}`
        : ref?.value && ref.value !== 'main'
          ? `&branch=${encodeURIComponent(ref.value)}`
          : '';

    const dashboardUrl = `${cleanBase}/dashboard?id=${encodedKey}${refQuery}`;
    const gateUrl = `${apiBase}/qualitygates/project_status?projectKey=${encodedKey}${refQuery}`;
    const measuresUrl = `${apiBase}/measures/component?component=${encodedKey}&metricKeys=coverage,bugs,vulnerabilities,code_smells,tests${refQuery}`;

    const gate$ = this.http.get<SonarQualityGateResponse>(gateUrl).pipe(
      timeout(REQUEST_TIMEOUT_MS),
      map((res) => this.parseGate(res.projectStatus?.status)),
      catchError(() => of<SonarGateState>('unavailable')),
    );

    const measures$ = this.http.get<SonarMeasuresResponse>(measuresUrl).pipe(
      timeout(REQUEST_TIMEOUT_MS),
      map((res) => res.component?.measures ?? []),
      catchError(() => of<{ metric: string; value?: string }[]>([])),
    );

    return forkJoin({ gate: gate$, measures: measures$ }).pipe(
      map(({ gate, measures }) => {
        const metricMap = new Map(measures.map((m) => [m.metric, m.value]));
        return {
          gate,
          coverage: this.toNumber(metricMap.get('coverage')),
          bugs: this.toNumber(metricMap.get('bugs')),
          vulnerabilities: this.toNumber(metricMap.get('vulnerabilities')),
          codeSmells: this.toNumber(metricMap.get('code_smells')),
          tests: this.toNumber(metricMap.get('tests')),
          dashboardUrl,
        };
      }),
    );
  }

  emptySonar(gate: SonarGateState, dashboardUrl: string | null): SonarStatus {
    return {
      gate,
      coverage: null,
      bugs: null,
      vulnerabilities: null,
      codeSmells: null,
      tests: null,
      dashboardUrl,
    };
  }

  private fetchAllRefs(
    repoUrl: string,
    sonarBaseUrl: string | undefined,
    projectKey: string | undefined,
    defaultRef: RepoRefOption,
  ): Observable<RepoRefOption[]> {
    const githubRepo = this.parseGitHubRepo(repoUrl);
    const repoBaseUrl = githubRepo ? `https://github.com/${githubRepo.owner}/${githubRepo.repo}` : '';

    const ghBranches$ = githubRepo
      ? this.http
          .get<GitHubBranchResponse[]>(
            `https://api.github.com/repos/${githubRepo.owner}/${githubRepo.repo}/branches?per_page=50`,
          )
          .pipe(
            timeout(REQUEST_TIMEOUT_MS),
            catchError(() => of<GitHubBranchResponse[]>([])),
          )
      : of<GitHubBranchResponse[]>([]);

    const ghPulls$ = githubRepo
      ? this.http
          .get<GitHubPullResponse[]>(
            `https://api.github.com/repos/${githubRepo.owner}/${githubRepo.repo}/pulls?state=open&per_page=30`,
          )
          .pipe(
            timeout(REQUEST_TIMEOUT_MS),
            catchError(() => of<GitHubPullResponse[]>([])),
          )
      : of<GitHubPullResponse[]>([]);

    const cleanBase = sonarBaseUrl?.trim().replace(/\/+$/, '');
    const cleanKey = projectKey?.trim();
    const encodedKey = cleanKey ? encodeURIComponent(cleanKey) : '';
    const apiBase = cleanBase ? this.resolveSonarApiBase(cleanBase) : '';

    const sonarBranches$ =
      apiBase && cleanKey
        ? this.http
            .get<SonarBranchesResponse>(`${apiBase}/project_branches/list?project=${encodedKey}`)
            .pipe(
              timeout(REQUEST_TIMEOUT_MS),
              map((r) => r.branches ?? []),
              catchError(() => of<NonNullable<SonarBranchesResponse['branches']>>([])),
            )
        : of<NonNullable<SonarBranchesResponse['branches']>>([]);

    const sonarPrs$ =
      apiBase && cleanKey
        ? this.http
            .get<SonarPullRequestsResponse>(
              `${apiBase}/project_pull_requests/list?project=${encodedKey}`,
            )
            .pipe(
              timeout(REQUEST_TIMEOUT_MS),
              map((r) => r.pullRequests ?? []),
              catchError(() => of<NonNullable<SonarPullRequestsResponse['pullRequests']>>([])),
            )
        : of<NonNullable<SonarPullRequestsResponse['pullRequests']>>([]);

    return forkJoin({
      ghBranches: ghBranches$,
      ghPulls: ghPulls$,
      sonarBranches: sonarBranches$,
      sonarPrs: sonarPrs$,
    }).pipe(
      map(({ ghBranches, ghPulls, sonarBranches, sonarPrs }) => {
        const branchMap = new Map<string, RepoRefOption>();
        const sonarUrlForBranch = (name: string) =>
          cleanBase && cleanKey
            ? `${cleanBase}/dashboard?id=${encodedKey}${name !== 'main' ? `&branch=${encodeURIComponent(name)}` : ''}`
            : null;
        const sonarUrlForPr = (key: string) =>
          cleanBase && cleanKey
            ? `${cleanBase}/dashboard?id=${encodedKey}&pullRequest=${encodeURIComponent(key)}`
            : null;

        branchMap.set('main', { ...defaultRef, sonarDashboardUrl: sonarUrlForBranch('main') });

        for (const b of ghBranches) {
          const url = repoBaseUrl ? `${repoBaseUrl}/tree/${encodeURIComponent(b.name)}` : repoUrl;
          branchMap.set(b.name, {
            id: `branch:${b.name}`,
            type: 'branch',
            value: b.name,
            label: b.name,
            githubUrl: url,
            sonarDashboardUrl: sonarUrlForBranch(b.name),
          });
        }

        for (const sb of sonarBranches) {
          const gate = this.parseGate(sb.status?.qualityGateStatus);
          const existing = branchMap.get(sb.name);
          const url =
            existing?.githubUrl ||
            (repoBaseUrl ? `${repoBaseUrl}/tree/${encodeURIComponent(sb.name)}` : repoUrl);
          branchMap.set(sb.name, {
            id: `branch:${sb.name}`,
            type: 'branch',
            value: sb.name,
            label: sb.name,
            githubUrl: url,
            sonarDashboardUrl: sonarUrlForBranch(sb.name),
            sonarGate: gate,
          });
        }

        const prMap = new Map<string, RepoRefOption>();

        for (const pr of ghPulls) {
          const key = String(pr.number);
          prMap.set(key, {
            id: `pr:${key}`,
            type: 'pr',
            value: key,
            label: `PR #${key} · ${pr.head.ref}`,
            githubUrl: pr.html_url,
            sonarDashboardUrl: sonarUrlForPr(key),
          });
        }

        for (const spr of sonarPrs) {
          const gate = this.parseGate(spr.status?.qualityGateStatus);
          const existing = prMap.get(spr.key);
          prMap.set(spr.key, {
            id: `pr:${spr.key}`,
            type: 'pr',
            value: spr.key,
            label: existing?.label ?? `PR #${spr.key} · ${spr.branch}`,
            githubUrl: existing?.githubUrl ?? spr.url ?? repoUrl,
            sonarDashboardUrl: sonarUrlForPr(spr.key),
            sonarGate: gate,
          });
        }

        const branches = Array.from(branchMap.values()).sort((a, b) => {
          if (a.value === 'main') return -1;
          if (b.value === 'main') return 1;
          return a.value.localeCompare(b.value);
        });

        const prs = Array.from(prMap.values()).sort((a, b) => Number(b.value) - Number(a.value));

        return [...branches, ...prs];
      }),
    );
  }

  private resolveSonarApiBase(cleanBase: string): string {
    if (/^https?:\/\/sonarcloud\.io$/i.test(cleanBase)) {
      return '/sonar-api';
    }
    return `${cleanBase}/api`;
  }

  private parseGitHubRepo(url: string): { owner: string; repo: string } | null {
    const match = url.match(/github\.com\/([^/]+)\/([^/]+)/i);
    if (!match) {
      return null;
    }
    return { owner: match[1], repo: match[2].replace(/\.git$/i, '') };
  }

  private parseGate(status?: string): SonarGateState {
    const normalized = status?.toUpperCase();
    if (normalized === 'OK') return 'ok';
    if (normalized === 'ERROR' || normalized === 'WARN') return 'error';
    return 'unavailable';
  }

  private toNumber(value?: string): number | null {
    if (value === undefined || value === null || value === '') {
      return null;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
}
