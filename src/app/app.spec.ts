import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { App } from './app';
import { routes } from './app.routes';
import { LogAggregator } from './logs/log-aggregator';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideRouter(routes),
        {
          provide: LogAggregator,
          useValue: {
            url: signal('http://127.0.0.1:3000'),
            state: signal('connected'),
            connectionError: signal(null),
            sources: signal([{ id: 'prod', name: 'Production', group: 'Prod', applications: ['BICEI-API'] }]),
            connect() {},
            fetchEvents: async () => [],
          },
        },
      ],
    }).compileComponents();
  });

  it('should open the Analyse log tab with the environments', async () => {
    const fixture = TestBed.createComponent(App);
    await TestBed.inject(Router).navigateByUrl('/');
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toContain('Analyse log');
    expect(el.querySelector('nav a.active')?.textContent).toContain('Analyse log');
    expect(el.textContent).toContain('Production');
  });
});
