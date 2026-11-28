import express from 'express';
import { clerkAuth, requireUser } from './auth/currentUser.js';
import { clerkWebhookRouter } from './auth/clerkWebhooks.js';
import generationRoutes from './jobs/generationRoutes.js';
import projectRoutes from './projects/projectRoutes.js';
import { logger } from './lib/logger.js';
import { redactSecrets } from './lib/redact.js';
import { jsonBody } from './lib/jsonBody.js';

/**
 * Builds the Express app. Tests pass `clerkOptions` (e.g. a local `jwtKey`)
 * and a stand-in `clerk` client so no request reaches Clerk's servers.
 */
export function createApp({ clerkOptions, clerk, webhookSigningSecret } = {}) {
    const app = express();

    app.get('/', (req, res) => {
        res.send('Hello World!');
    });

    // Clerk signs webhook deliveries; they carry no user session.
    app.use('/webhooks', clerkWebhookRouter(
        webhookSigningSecret === undefined ? {} : { signingSecret: webhookSigningSecret },
    ));

    // Everything below needs a signed-in Clerk user.
    const signedIn = [clerkAuth({ ...clerkOptions, ...(clerk ? { clerkClient: clerk } : {}) }), requireUser({ clerk })];

    // Each router parses its own JSON bodies (lib/jsonBody.js), so a route
    // that needs a bigger limit sets it where the route is defined.
    app.use('/jobs', ...signedIn, jsonBody(), generationRoutes);
    app.use('/projects', ...signedIn, projectRoutes);

    // Catch-all: any request not matched above returns a JSON 404
    app.use((req, res) => {
        res.status(404).json({ error: 'Not found' });
    });

    app.use((err, req, res, next) => {
        // Domain errors carry a `status`; everything else is a real 500.
        const status = err.status || 500;

        if (status >= 500) {
            logger.error('Request failed', { error: err, method: req.method, path: req.path });
        }

        const message = status >= 500
            ? 'Internal server error'
            : status === 400 && err.type === 'entity.parse.failed'
                ? 'Invalid JSON request body'
                : redactSecrets(err.message || 'Request failed');

        res.status(status).json({ error: message });
    });

    return app;
}

export default createApp();
