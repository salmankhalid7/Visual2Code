import { createChatgptCallbackRouter } from './ai/chatgpt/chatgptRoutes.js';
import express from 'express';
import { clerkAuth, requireUser } from './auth/currentUser.js';
import { clerkWebhookRouter } from './auth/clerkWebhooks.js';
import meRoutes from './auth/meRoutes.js';
import { createAiRouter } from './ai/aiRoutes.js';
import generationRoutes from './jobs/generationRoutes.js';
import { createProjectRouter } from './projects/projectRoutes.js';
import { createFormRouter } from './forms/formRoutes.js';
import { createPayRouter, createPaymentWebhookRouter } from './payments/paymentRoutes.js';
import { createStatsRouter } from './stats/statsRoutes.js';
import { createUsageRouter } from './usage/usageRoutes.js';
import { createSkillRouter } from './skills/skillRoutes.js';
import { createGithubCallbackRouter, createGithubRouter } from './github/githubRoutes.js';
import { createVercelCallbackRouter, createVercelRouter } from './deploy/deployRoutes.js';
import { createShareRouter } from './projects/shareRoutes.js';
import { createDribbbleRouter } from './dribbble/dribbbleRoutes.js';
import { stackChoices } from './stacks/index.js';
import { env } from './env.js';
import { logger } from './lib/logger.js';
import { redactSecrets } from './lib/redact.js';
import { jsonBody } from './lib/jsonBody.js';
import { createRateLimiter, rateLimit } from './lib/rateLimit.js';
import { getRedisClient } from './redis/connection.js';

const HOUR = 60 * 60;

/**
 * Builds the Express app. Tests pass `clerkOptions` (e.g. a local `jwtKey`),
 * a stand-in `clerk` client and their own `rateLimiter`, so no request
 * reaches Clerk's servers or the shared Redis.
 */
export function createApp({ clerkOptions, clerk, webhookSigningSecret, rateLimiter, limits = env.rateLimits } = {}) {
    const app = express();

    // The frontend reaches the API through its own server (the Next.js /api
    // rewrite); trust that proxy's X-Forwarded-For for the client IP.
    app.set('trust proxy', env.trustProxy);

    // Don't advertise the framework; basic hardening for a JSON API.
    app.disable('x-powered-by');
    app.use((req, res, next) => {
        res.set({
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Referrer-Policy': 'no-referrer',
        });
        next();
    });

    // Health check for load balancers and uptime monitors.
    app.get(['/', '/health'], (req, res) => {
        res.json({ name: 'Visual2Code API', status: 'ok' });
    });

    // Clerk signs webhook deliveries; they carry no user session.
    app.use('/webhooks', clerkWebhookRouter(
        webhookSigningSecret === undefined ? {} : { signingSecret: webhookSigningSecret },
    ));

    // Rate limits, counted in Redis per signed-in user (and per workspace
    // for AI generations, which cost money). See README "Rate limits".
    const limiter = rateLimiter ?? createRateLimiter(getRedisClient, { prefix: env.redisKeyPrefix });
    const byUser = (req) => `u${req.user.id}`;
    const byWorkspace = (req) => (req.workspace.organizationId ? `o${req.workspace.organizationId}` : `u${req.user.id}`);
    const apiLimit = rateLimit(limiter, [
        { name: 'api', limit: limits.apiPerMinute, windowSeconds: 60, key: byUser },
    ]);
    const projectLimits = {
        generationLimit: rateLimit(limiter, [
            {
                name: 'gen-user', limit: limits.generationsPerHour, windowSeconds: HOUR, key: byUser,
                message: `You can start up to ${limits.generationsPerHour} generations per hour. Please try again later.`,
            },
            {
                name: 'gen-workspace', limit: limits.workspaceGenerationsPerHour, windowSeconds: HOUR, key: byWorkspace,
                message: `This workspace has reached its ${limits.workspaceGenerationsPerHour} generations per hour. Please try again later.`,
            },
        ]),
        uploadLimit: rateLimit(limiter, [
            { name: 'upload', limit: limits.uploadsPerHour, windowSeconds: HOUR, key: byUser, message: 'Too many image uploads. Please try again later.' },
        ]),
        exportLimit: rateLimit(limiter, [
            { name: 'export', limit: limits.exportsPerHour, windowSeconds: HOUR, key: byUser, message: 'Too many downloads. Please try again later.' },
        ]),
        githubLimit: rateLimit(limiter, [
            { name: 'github', limit: limits.githubPerHour, windowSeconds: HOUR, key: byUser, message: 'Too many GitHub syncs. Please try again later.' },
        ]),
        publishLimit: rateLimit(limiter, [
            { name: 'publish', limit: limits.publishPerHour, windowSeconds: HOUR, key: byUser, message: 'Too many publishes. Please try again later.' },
        ]),
        photoLimit: rateLimit(limiter, [
            { name: 'photos', limit: limits.photoSearchesPerHour, windowSeconds: HOUR, key: byUser, message: 'Too many photo searches. Please try again later.' },
        ]),
    };

    // GitHub's redirect after "Connect GitHub": no session of ours (the signed
    // state names the user), so it comes before the signed-in routes.
    app.use('/github/callback', createGithubCallbackRouter());

    app.use('/vercel/callback', createVercelCallbackRouter());

    // OpenAI's redirect after "Connect ChatGPT" (the one-time state names the person).
    app.use('/chatgpt/callback', createChatgptCallbackRouter());

    // A project's read-only share link: public (the token is the secret), limited per address.
    app.use('/share', rateLimit(limiter, [
        { name: 'share', limit: limits.shareViewsPerMinute, windowSeconds: 60, key: (req) => `ip:${req.ip}`, message: 'Too many requests. Please wait a moment.' },
    ]), createShareRouter({
        commentLimit: rateLimit(limiter, [
            { name: 'share-comment', limit: limits.shareCommentsPerHour, windowSeconds: 3600, key: (req) => `ip:${req.ip}`, message: 'Too much feedback from here. Please wait a while.' },
        ]),
    }));

    // Forms on generated sites send here: public, any website, limited per address.
    // Page views from published sites (src/stats/): public, limited per address.
    app.use('/stats', createStatsRouter({
        visitLimit: rateLimit(limiter, [
            { name: 'site-visit', limit: limits.siteVisitsPerHour, windowSeconds: 3600, key: (req) => `ip:${req.ip}`, message: 'Too many requests.' },
        ]),
    }));
    app.use('/forms', createFormRouter({
        submitLimit: rateLimit(limiter, [
            { name: 'form-submit', limit: limits.formSubmissionsPerHour, windowSeconds: 3600, key: (req) => `ip:${req.ip}`, message: 'Too many messages. Please try again later.' },
        ]),
    }));

    // Pay buttons on generated sites (src/payments/): public, any website, limited per address.
    app.use('/pay', createPayRouter({
        payLimit: rateLimit(limiter, [
            { name: 'checkout', limit: limits.checkoutsPerHour, windowSeconds: 3600, key: (req) => `ip:${req.ip}`, message: 'Too many tries. Please wait a while.' },
        ]),
    }));
    // Stripe's events; checked by signature, so no sign-in.
    app.use('/payments', createPaymentWebhookRouter());

    // Everything below needs a signed-in Clerk user.
    // Token checks always use the real Clerk client (tests pass a local
    // `jwtKey` in clerkOptions); a test's stand-in `clerk` only answers the
    // user and team lookups in requireUser.
    const signedIn = [
        clerkAuth(clerkOptions),
        requireUser({ clerk }),
        apiLimit,
    ];

    // Each router parses its own JSON bodies (lib/jsonBody.js), so a route
    // that needs a bigger limit sets it where the route is defined.
    app.use('/jobs', ...signedIn, jsonBody(), generationRoutes);
    app.use('/projects', ...signedIn, createProjectRouter(projectLimits));
    app.use('/github', ...signedIn, createGithubRouter({ githubLimit: projectLimits.githubLimit }));
    app.use('/vercel', ...signedIn, createVercelRouter());
    app.use('/ai', ...signedIn, jsonBody(), createAiRouter({
        keyCheckLimit: rateLimit(limiter, [
            { name: 'key-check', limit: 20, windowSeconds: HOUR, key: byUser, message: 'Too many key checks. Please try again in an hour.' },
        ]),
    }));
    app.use('/usage', ...signedIn, jsonBody(), createUsageRouter());
    app.use('/skills', ...signedIn, jsonBody(), createSkillRouter({
        fetchLimit: rateLimit(limiter, [
            { name: 'skills', limit: limits.skillsPerHour, windowSeconds: HOUR, key: byUser, message: 'Too many skill searches and imports. Please try again later.' },
        ]),
        improveLimit: projectLimits.generationLimit,
    }));
    // The technologies a project can be generated in, for the stack picker.
    app.get('/stacks', ...signedIn, (req, res) => res.json({ data: stackChoices() }));

    // The Dribbble reference pipeline (src/dribbble/): search for a niche,
    // extract a design system from the strongest shot, build an original site.
    app.use('/dribbble', ...signedIn, jsonBody(), createDribbbleRouter({
        searchLimit: projectLimits.photoLimit,
        generateLimit: projectLimits.generationLimit,
    }));
    app.use(['/me', '/audit-events'], ...signedIn);
    app.use(meRoutes);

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

        // Domain errors may carry extra fields the client acts on (a `code`
        // such as "github_diverged", and what it needs to show).
        const extra = status < 500 && err.details && typeof err.details === 'object' ? err.details : {};
        res.status(status).json({ ...extra, error: message });
    });

    return app;
}

export default createApp();
