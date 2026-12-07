# InvoiceSupervisor

This project was generated using [Angular CLI](https://github.com/angular/angular-cli) version 22.2.7.

## Development server

To start a local development server, run:

```bash
ng serve
```

Once the server is running, open your browser and navigate to `http://localhost:4200/`. The application will automatically reload whenever you modify any of the source files.

## Connexion à logAggregator

La page « Analyse log » lit les logs via logAggregator, qui doit tourner sur votre machine (`http://127.0.0.1:3000`).

Pour utiliser le site publié sur GitHub Pages (<https://gregory62120.github.io/supervisor/>), autorisez son adresse au démarrage, depuis le dossier de logAggregator :

macOS / Linux :

```bash
LOG_AGGREGATOR_ALLOWED_ORIGINS=https://gregory62120.github.io ./start.sh
```

Windows, PowerShell :

```powershell
$env:LOG_AGGREGATOR_ALLOWED_ORIGINS="https://gregory62120.github.io"; .\start.cmd
```

Windows, invite de commandes (cmd) :

```bat
set "LOG_AGGREGATOR_ALLOWED_ORIGINS=https://gregory62120.github.io" && start.cmd
```

L'adresse s'écrit sans `/supervisor` ni `/` final. Sans cette variable, logAggregator refuse la connexion (`403 Forbidden`). Si le navigateur demande l'accès au réseau local, acceptez.

## Déploiement

Chaque push sur `main` lance les tests, compile et publie le site sur GitHub Pages (voir `.github/workflows/deploy.yml`).

## Code scaffolding

Angular CLI includes powerful code scaffolding tools. To generate a new component, run:

```bash
ng generate component component-name
```

For a complete list of available schematics (such as `components`, `directives`, or `pipes`), run:

```bash
ng generate --help
```

## Building

To build the project run:

```bash
ng build
```

This will compile your project and store the build artifacts in the `dist/` directory. By default, the production build optimizes your application for performance and speed.

## Running unit tests

To execute unit tests with the [Vitest](https://vitest.dev/) test runner, use the following command:

```bash
ng test
```

## Running end-to-end tests

For end-to-end (e2e) testing, run:

```bash
ng e2e
```

Angular CLI does not come with an end-to-end testing framework by default. You can choose one that suits your needs.

## Additional Resources

For more information on using the Angular CLI, including detailed command references, visit the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli) page.
