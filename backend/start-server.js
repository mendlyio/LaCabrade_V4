#!/usr/bin/env node

/**
 * Script de démarrage robuste pour Medusa avec retry sur PostgreSQL
 * Gère les problèmes de connexion au démarrage sur Railway
 */

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { Client } = require('pg');

const MAX_RETRIES = 15;
const RETRY_DELAY = 5000; // 5 secondes
// Sur Railway, Postgres est souvent déjà prêt - réduire l'attente initiale
const POSTGRES_INITIAL_WAIT = process.env.RAILWAY_HEALTHCHECK_TIMEOUT_SEC ? 3000 : 10000;

// S'assurer que node_modules/.bin est dans le PATH (critique pour Docker/Railway)
function ensurePath() {
  const cwd = process.cwd();
  const binPath = path.join(cwd, 'node_modules', '.bin');
  if (fs.existsSync(binPath)) {
    process.env.PATH = `${binPath}:${process.env.PATH || ''}`;
    console.log('   PATH includes node_modules/.bin');
  }
}

// Vérifier les variables d'environnement critiques
function checkEnvironment() {
  const required = ['DATABASE_URL', 'JWT_SECRET', 'COOKIE_SECRET'];
  const missing = required.filter(key => !process.env[key]);
  
  if (missing.length > 0) {
    console.error('❌ ERROR: Missing required environment variables:');
    missing.forEach(key => console.error(`  - ${key}`));
    process.exit(1);
  }
  
  console.log('✅ Environment variables validated');
}

/**
 * Ajustements manuels de soldes bons cadeaux (magasin / support).
 * Idempotent : ne fait rien si le solde est déjà à la valeur cible.
 */
async function applyPendingGiftCardBalanceFixes(client) {
  const fixes = [
    {
      code: 'LC-GPSK-FLQQ-CHY5',
      email: 'charlotte-12@hotmail.fr',
      balance: 29.27,
      reason: 'Partie dépensée en magasin — solde restant 29,27€',
    },
  ]

  for (const fix of fixes) {
    try {
      const { rows } = await client.query(
        `SELECT id, balance, promotion_id, status
         FROM gift_card_tracking
         WHERE code = $1
           AND lower(recipient_email) = lower($2)
           AND deleted_at IS NULL
         LIMIT 1`,
        [fix.code, fix.email]
      )

      if (!rows.length) {
        console.log(`[GiftCard Fix] ${fix.code}: introuvable, skip`)
        continue
      }

      const gc = rows[0]
      const current = Number(gc.balance)
      if (Math.abs(current - fix.balance) < 0.005 && gc.status === 'active') {
        console.log(`[GiftCard Fix] ${fix.code}: déjà à ${fix.balance}€`)
        continue
      }

      const rawBalance = JSON.stringify({
        value: String(fix.balance),
        precision: 20,
      })
      const newStatus = fix.balance <= 0 ? 'depleted' : 'active'

      await client.query(
        `UPDATE gift_card_tracking
         SET balance = $1,
             raw_balance = $2::jsonb,
             status = $3,
             updated_at = now()
         WHERE id = $4`,
        [fix.balance, rawBalance, newStatus, gc.id]
      )

      if (gc.promotion_id) {
        try {
          await client.query(
            `UPDATE promotion_application_method
             SET value = $1,
                 raw_value = $2::jsonb
             WHERE promotion_id = $3`,
            [fix.balance, rawBalance, gc.promotion_id]
          )
          if (newStatus === 'active') {
            await client.query(
              `UPDATE promotion SET status = 'active', updated_at = now() WHERE id = $1`,
              [gc.promotion_id]
            )
          }
        } catch (promoErr) {
          console.log(
            `[GiftCard Fix] ${fix.code}: tracking OK, promo non mise à jour (${promoErr.message})`
          )
        }
      }

      console.log(
        `[GiftCard Fix] ✅ ${fix.code}: ${current}€ → ${fix.balance}€ (${fix.reason})`
      )
    } catch (err) {
      console.log(`[GiftCard Fix] ⚠️ ${fix.code}: ${err.message}`)
    }
  }
}

/**
 * Filet de sécurité : un GC-050 (50 €) stocké en centimes (5000) ne doit
 * jamais rester à 5000 € de valeur faciale / de promotion.
 */
async function sanitizeGiftCardCentAmounts(client) {
  try {
    const { rows } = await client.query(
      `SELECT id, code, original_amount, balance, promotion_id, status
       FROM gift_card_tracking
       WHERE deleted_at IS NULL
         AND original_amount > 500
       LIMIT 200`
    )
    if (!rows.length) return

    for (const gc of rows) {
      try {
      const original = Number(gc.original_amount)
      const euros = Math.round((original / 100) * 100) / 100
      if (euros < 10 || euros > 500) {
        console.log(
          `[GiftCard Fix] ${gc.code}: original_amount=${original} hors conversion, skip`
        )
        continue
      }
      const ratio = euros / original
      const newBalance = Math.round(Number(gc.balance) * ratio * 100) / 100
      const rawOriginal = JSON.stringify({ value: String(euros), precision: 20 })
      const rawBalance = JSON.stringify({ value: String(newBalance), precision: 20 })
      const newStatus = newBalance <= 0 ? "depleted" : gc.status

      try {
        await client.query(
          `UPDATE gift_card_tracking
           SET original_amount = $1,
               raw_original_amount = $2::jsonb,
               balance = $3,
               raw_balance = $4::jsonb,
               status = $5,
               updated_at = now()
           WHERE id = $6`,
          [euros, rawOriginal, newBalance, rawBalance, newStatus, gc.id]
        )
      } catch {
        await client.query(
          `UPDATE gift_card_tracking
           SET original_amount = $1,
               balance = $2,
               raw_balance = $3::jsonb,
               status = $4,
               updated_at = now()
           WHERE id = $5`,
          [euros, newBalance, rawBalance, newStatus, gc.id]
        )
      }

      if (gc.promotion_id) {
        try {
          await client.query(
            `UPDATE promotion_application_method
             SET value = $1,
                 raw_value = $2::jsonb
             WHERE promotion_id = $3`,
            [euros, rawOriginal, gc.promotion_id]
          )
        } catch (promoErr) {
          console.log(
            `[GiftCard Fix] ${gc.code}: tracking OK, promo non mise à jour (${promoErr.message})`
          )
        }
      }

      console.log(
        `[GiftCard Fix] ✅ ${gc.code}: ${original} → ${euros}€ (solde ${newBalance}€, centimes → euros)`
      )
      } catch (rowErr) {
        console.log(`[GiftCard Fix] ⚠️ ${gc.code}: ${rowErr.message}`)
      }
    }
  } catch (err) {
    console.log(`[GiftCard Fix] ⚠️ sanitize centimes: ${err.message}`)
  }
}

// Attendre que PostgreSQL soit prêt
async function waitForPostgres() {
  // Attente initiale pour laisser PostgreSQL démarrer complètement
  console.log(`⏳ Waiting ${POSTGRES_INITIAL_WAIT / 1000}s for PostgreSQL to start...`);
  await new Promise(resolve => setTimeout(resolve, POSTGRES_INITIAL_WAIT));
  
  for (let i = 0; i < MAX_RETRIES; i++) {
    console.log(`⏳ Attempting to connect to PostgreSQL (attempt ${i + 1}/${MAX_RETRIES})...`);
    console.log(`   Database host: ${process.env.DATABASE_URL?.split('@')[1]?.split('/')[0] || 'unknown'}`);
    
    const client = new Client({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 10000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
    });
    
    try {
      await client.connect();
      console.log('   ✓ Connected to PostgreSQL');
      await client.query('SELECT 1');
      console.log('   ✓ Query test successful');
      // One-shot ops: ajustement soldes bons cadeaux (idempotent)
      await applyPendingGiftCardBalanceFixes(client);
      await sanitizeGiftCardCentAmounts(client);
      await client.end();
      console.log('✅ PostgreSQL is ready!');
      return true;
    } catch (error) {
      console.log(`⚠️  PostgreSQL not ready: ${error.code || error.message}`);
      console.log(`   Error details: ${error.errno}, ${error.syscall}`);
      try {
        await client.end();
      } catch (e) {
        // Ignore cleanup errors
      }
      
      if (i < MAX_RETRIES - 1) {
        console.log(`⏳ Waiting ${RETRY_DELAY / 1000}s before retry...`);
        await new Promise(resolve => setTimeout(resolve, RETRY_DELAY));
      }
    }
  }
  
  console.error(`❌ Failed to connect to PostgreSQL after ${MAX_RETRIES} attempts`);
  console.error(`   Last DATABASE_URL host: ${process.env.DATABASE_URL?.split('@')[1]?.split('/')[0] || 'not set'}`);
  return false;
}

// Exécuter une commande avec retry (utilise npx pour init-backend)
async function runCommandWithRetry(command, args, retries = MAX_RETRIES) {
  const cmd = command === 'init-backend' ? 'npx' : command;
  const cmdArgs = command === 'init-backend' ? ['init-backend'] : args;
  
  for (let i = 0; i < retries; i++) {
    console.log(`🔧 Running: ${cmd} ${cmdArgs.join(' ')} (attempt ${i + 1}/${retries})`);
    
    try {
      await new Promise((resolve, reject) => {
        const proc = spawn(cmd, cmdArgs, {
          stdio: 'inherit',
          shell: true,
          env: process.env,
        });
        
        proc.on('close', (code) => {
          if (code === 0) {
            resolve();
          } else {
            reject(new Error(`Process exited with code ${code}`));
          }
        });
        
        proc.on('error', reject);
      });
      
      console.log('✅ Command completed successfully');
      return true;
    } catch (error) {
      console.log(`⚠️  Command failed: ${error.message}`);
      
      if (i < retries - 1) {
        console.log(`⏳ Waiting ${RETRY_DELAY / 1000}s before retry...`);
        await new Promise(resolve => setTimeout(resolve, RETRY_DELAY));
      }
    }
  }
  
  console.error(`❌ Command failed after ${retries} attempts`);
  return false;
}

// Fonction principale
async function main() {
  console.log('🚀 Starting Medusa backend with retry mechanism...\n');
  console.log(`   Node version: ${process.version}`);
  console.log(`   Working directory: ${process.cwd()}`);
  console.log(`   Environment: ${process.env.NODE_ENV || 'not set'}\n`);
  
  ensurePath();
  
  // Étape 1 : Vérifier les variables d'environnement
  checkEnvironment();
  
  // Étape 2 : Attendre PostgreSQL
  const postgresReady = await waitForPostgres();
  if (!postgresReady) {
    console.error('\n❌ Cannot start backend without database connection');
    console.error('   Please ensure:');
    console.error('   1. PostgreSQL service is running on Railway');
    console.error('   2. DATABASE_URL is correctly configured');
    console.error('   3. The database is accessible from this service');
    process.exit(1);
  }
  
  // Étape 3 : Initialiser le backend
  console.log('\n🔧 Initializing backend (migrations, seeds, admin)...');
  const initSuccess = await runCommandWithRetry('init-backend', [], 5);
  if (!initSuccess) {
    console.error('\n❌ Backend initialization failed after multiple attempts');
    console.error('   This could be due to:');
    console.error('   1. Database connection instability');
    console.error('   2. Migration conflicts');
    console.error('   3. Insufficient permissions');
    process.exit(1);
  }
  
  // Étape 4 : Démarrer le serveur
  console.log('\n🚀 Starting Medusa server...');
  console.log('   Server will be available on port 9000');
  
  // Heap Node.js : ne jamais égaler le plafond cgroup Railway (2 Go).
  // --max-old-space-size=2048 + buffers natifs (images Odoo, pg) → SIGKILL 137.
  const DEFAULT_HEAP_MB = 1536;
  let nodeOptions = process.env.NODE_OPTIONS || '';
  const explicitHeap = process.env.NODE_MAX_OLD_SPACE_SIZE;
  const existingHeapMatch = nodeOptions.match(/--max-old-space-size=(\d+)/);
  let heapMb = explicitHeap
    ? Number(explicitHeap)
    : existingHeapMatch
      ? Number(existingHeapMatch[1])
      : DEFAULT_HEAP_MB;
  if (!Number.isFinite(heapMb) || heapMb <= 0) {
    heapMb = DEFAULT_HEAP_MB;
  }
  // L'ancien défaut 2048 saturait le conteneur 2 Go. On recadre sauf override explicite.
  if (!explicitHeap && heapMb >= 2048) {
    heapMb = DEFAULT_HEAP_MB;
  }
  if (existingHeapMatch) {
    nodeOptions = nodeOptions.replace(
      /--max-old-space-size=\d+/,
      `--max-old-space-size=${heapMb}`
    );
  } else {
    nodeOptions = `${nodeOptions} --max-old-space-size=${heapMb}`.trim();
  }
  process.env.NODE_OPTIONS = nodeOptions;
  console.log(`   Node memory limit: ${heapMb} MB`);
  
  const medusaServerPath = path.join(process.cwd(), '.medusa', 'server');
  if (!fs.existsSync(medusaServerPath)) {
    console.error('❌ .medusa/server not found. Build may have failed.');
    process.exit(1);
  }
  
  // Railway private networking (legacy) résout *.railway.internal en IPv6.
  // listen(::) est dual-stack : IPv6 privé + IPv4 public. HOST explicite
  // évite un bind 0.0.0.0-only si l'environnement le forçait.
  const medusaEnv = { ...process.env };
  if (process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PRIVATE_DOMAIN) {
    medusaEnv.HOST = '::';
  }

  const proc = spawn('npx', ['medusa', 'start', '--verbose'], {
    stdio: 'inherit',
    shell: true,
    cwd: medusaServerPath,
    env: medusaEnv,
  });
  
  proc.on('error', (error) => {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  });
  
  proc.on('close', (code) => {
    console.log(`\nServer process exited with code ${code}`);
    process.exit(code || 0);
  });
  
  // Garder le processus parent vivant
  process.stdin.resume();
}

// Gestion des signaux pour arrêt propre
process.on('SIGTERM', () => {
  console.log('Received SIGTERM, shutting down gracefully...');
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('Received SIGINT, shutting down gracefully...');
  process.exit(0);
});

// Lancer le script
main().catch((error) => {
  console.error('❌ Fatal error:', error);
  process.exit(1);
});

