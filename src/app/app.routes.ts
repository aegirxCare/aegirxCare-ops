import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', redirectTo: 'accueil', pathMatch: 'full' },
  {
    path: 'accueil',
    loadComponent: () => import('./sites/sites.component').then((m) => m.SitesComponent),
  },
  {
    path: 'details/:id',
    loadComponent: () => import('./details/details.component').then((m) => m.DetailsComponent),
  },
  { path: '**', redirectTo: 'accueil' },
];
