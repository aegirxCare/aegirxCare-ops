import { Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { forkJoin } from 'rxjs';
import Site from '../models/sites';
import { DependencyCheckResult, MonitoringService } from '../services/monitoring.service';
import sitesJson from '../site.json';

interface SiteSummary {
  loading: boolean;
  upCount: number;
  healthTotal: number;
  sonarOkCount: number;
  sonarErrorCount: number;
  sonarTotal: number;
}

@Component({
  selector: 'app-sites',
  styleUrl: './sites.component.css',
  templateUrl: './sites.component.html',
})
export class SitesComponent implements OnInit {
  private readonly router = inject(Router);
  private readonly monitoring = inject(MonitoringService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly sites = signal<Site[]>(sitesJson);
  protected readonly summaries = signal<Record<string, SiteSummary>>({});

  ngOnInit(): void {
    for (const site of this.sites()) {
      this.checkSite(site);
    }
  }

  protected getSummary(siteId: string): SiteSummary {
    return (
      this.summaries()[siteId] ?? {
        loading: true,
        upCount: 0,
        healthTotal: 0,
        sonarOkCount: 0,
        sonarErrorCount: 0,
        sonarTotal: 0,
      }
    );
  }

  protected navigateToDetails(id: string): void {
    this.router.navigate(['/details', id]);
  }

  private checkSite(site: Site): void {
    const deps = site.dependencies ?? [];
    if (deps.length === 0) {
      this.setSummary(site.id, {
        loading: false,
        upCount: 0,
        healthTotal: 0,
        sonarOkCount: 0,
        sonarErrorCount: 0,
        sonarTotal: 0,
      });
      return;
    }

    forkJoin(deps.map((dep) => this.monitoring.checkDependency(dep, site.sonarUrl)))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((results: DependencyCheckResult[]) => {
        const withHealth = results.filter((r) => r.health !== 'none');
        const withSonar = results.filter((r) => r.sonar.gate !== 'none');

        this.setSummary(site.id, {
          loading: false,
          upCount: withHealth.filter((r) => r.health === 'up').length,
          healthTotal: withHealth.length,
          sonarOkCount: withSonar.filter((r) => r.sonar.gate === 'ok').length,
          sonarErrorCount: withSonar.filter((r) => r.sonar.gate === 'error').length,
          sonarTotal: withSonar.length,
        });
      });
  }

  private setSummary(siteId: string, summary: SiteSummary): void {
    this.summaries.update((current) => ({ ...current, [siteId]: summary }));
  }
}
