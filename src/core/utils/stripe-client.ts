/*
 * Stripe client factory.
 *
 * Production: talks to api.stripe.com.
 * Test:       set STRIPE_API_BASE (e.g. http://127.0.0.1:12111) to point
 *             the engine at stripe-mock — the official Stripe test
 *             server (https://github.com/stripe/stripe-mock). The
 *             integration code is unchanged; only the transport target
 *             moves. Never set in production.
 */

import Stripe from 'stripe';

const API_VERSION = '2026-06-24.dahlia' as Stripe.LatestApiVersion;

export function createStripeClient(secretKey: string): Stripe {
  const base = process.env.STRIPE_API_BASE?.trim();

  if (base) {
    try {
      const url = new URL(base);

      return new Stripe(secretKey, {
        apiVersion: API_VERSION,
        host: url.hostname,
        port: url.port ? Number(url.port) : undefined,
        protocol: url.protocol.replace(':', '') as 'http' | 'https'
      });
    } catch {
      throw new Error(`STRIPE_API_BASE inválido: ${base}`);
    }
  }

  return new Stripe(secretKey, { apiVersion: API_VERSION });
}
