import type { Routes } from '@angular/router';
import { Broadcast } from './pages/broadcast/broadcast';
import { Home } from './pages/home/home';
import { Listen } from './pages/listen/listen';

// Eager routes only: the release build must be a single file with no lazy chunks.
export const routes: Routes = [
  { path: '', component: Home, title: 'Airbit' },
  { path: 'listen', component: Listen, title: 'Airbit · Listen' },
  { path: 'broadcast', component: Broadcast, title: 'Airbit · Broadcast' },
  { path: '**', redirectTo: '' },
];
