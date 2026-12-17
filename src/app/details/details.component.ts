import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { forkJoin, map } from 'rxjs';
import Site from '../models/sites';
import {
  DependencyCheckResult,
  MonitoringService,
  RepoRefOption,
} from '../services/monitoring.service';
import sitesJson from '../site.json';

@Component({
  selector: 'app-detail',
  imports: [RouterLink],
  styleUrl: './details.component.css',
  templateUrl: './details.component.html',
})
export class DetailsComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly monitoring = inject(MonitoringService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly allSites: Site[] = sitesJson;

  private readonly siteId = toSignal(
    this.route.paramMap.pipe(map((params) => params.get('id'))),
    { initialValue: this.route.snapshot.paramMap.get('id') },
  );

  protected readonly site = computed(() =>
    this.allSites.find((item) => item.id === this.siteId()),
  );

  protected readonly checking = signal<boolean>(false);
  protected readonly results = signal<DependencyCheckResult[]>([]);
  protected readonly expandedRepos = signal<Record<string, boolean>>({});

  protected readonly healthStats = computed(() => {
    const withHealth = this.results().filter((r) => r.health !== 'none');
    const up = withHealth.filter((r) => r.health === 'up').length;
    return { up, total: withHealth.length };
  });

  protected readonly sonarStats = computed(() => {
    const withSonar = this.results().filter((r) => r.sonar.gate !== 'none');
    const ok = withSonar.filter((r) => r.sonar.gate === 'ok').length;
    const error = withSonar.filter((r) => r.sonar.gate === 'error').length;
    const coverages = withSonar
      .map((r) => r.sonar.coverage)
      .filter((c): c is number => c !== null);
    const avgCoverage =
      coverages.length > 0
        ? Math.round((coverages.reduce((a, b) => a + b, 0) / coverages.length) * 10) / 10
        : null;
    return { ok, error, total: withSonar.length, avgCoverage };
  });

  constructor() {
    effect(() => {
      const current = this.site();
      if (current) {
        this.runChecks(current);
      } else {
        this.results.set([]);
      }
    });
  }

  protected refresh(): void {
    const current = this.site();
    if (current) {
      this.runChecks(current);
    }
  }

  protected isExpanded(depName: string): boolean {
    return Boolean(this.expandedRepos()[depName]);
  }

  protected toggleExpand(depName: string): void {
    this.expandedRepos.update((current) => ({
      ...current,
      [depName]: !current[depName],
    }));
  }

  protected getBranchCount(dep: DependencyCheckResult): number {
    return dep.refs.filter((r) => r.type === 'branch').length;
  }

  protected getPrCount(dep: DependencyCheckResult): number {
    return dep.refs.filter((r) => r.type === 'pr').length;
  }

  protected getRefs(dep: DependencyCheckResult): RepoRefOption[] {
    return dep.refs;
  }

  private runChecks(current: Site): void {
    const deps = current.dependencies ?? [];
    if (deps.length === 0) {
      this.results.set([]);
      this.checking.set(false);
      return;
    }

    this.checking.set(true);
    this.results.set(
      deps.map((dep) => ({
        name: dep.name,
        repoUrl: dep.repoUrl,
        healthUrl: dep.healthUrl,
        sonarProjectKey: dep.sonarProjectKey,
        health: dep.healthUrl ? 'loading' : 'none',
        sonar: this.monitoring.emptySonar(
          current.sonarUrl && dep.sonarProjectKey ? 'loading' : 'none',
          current.sonarUrl && dep.sonarProjectKey
            ? `${current.sonarUrl.replace(/\/+$/, '')}/dashboard?id=${encodeURIComponent(dep.sonarProjectKey)}`
            : null,
        ),
        refs: [
          {
            id: 'branch:main',
            type: 'branch',
            value: 'main',
            label: 'main',
            githubUrl: dep.repoUrl,
          },
        ],
        selectedRefId: 'branch:main',
      })),
    );

    forkJoin(deps.map((dep) => this.monitoring.checkDependency(dep, current.sonarUrl)))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((checked) => {
        this.results.set(checked);
        this.checking.set(false);
      });
  }
}
