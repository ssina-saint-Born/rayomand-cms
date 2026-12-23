import { Pool, PoolClient, types } from "pg";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { schema } from "./schema";
import { MODELING_SCHEMA } from "./modeling/schema";
import { DISCOVERY_MIGRATIONS } from "./discovery/migrations";
import { POST_PASSWORD_MIGRATIONS } from "./post-password-migration";
import { IMAGE_MIGRATIONS } from "./image-migration";
import { ASSEMBLY_MIGRATIONS } from "./assembly/migration";
import { LEARNING_MIGRATIONS } from "./learning/migration";
import { SOCIAL_FEED_MIGRATIONS } from "./social-feed/migration";
import { CHATDESK_MIGRATIONS } from "./chatdesk/migration";
import { MCP_MIGRATIONS } from "./mcp/migration";
import { ACCESS_KEY_MIGRATIONS } from "./access/jwt-keys";
import { AUDIT_MIGRATIONS } from "./security/audit-log";
import { TWO_FACTOR_MIGRATIONS } from "./security/two-factor";
import { HIGH_TRAFFIC_INDEXES } from "./db/migrations/high-traffic-indexes";
import { SMS_AND_V52_REMEDIATION } from "./db/migrations/sms-and-v52-remediation";
import { PROFILE_FIELD_MIGRATIONS } from "./access/profile-fields/migration";
types.setTypeParser(20, Number);
types.setTypeParser(1700, Number);
const state = globalThis as unknown as {
    ryPool?: Pool;
    ryMigration?: Promise<void>;
    ryTransaction?: AsyncLocalStorage<PoolClient>;
};
const context = state.ryTransaction ??= new AsyncLocalStorage<PoolClient>();

// The bundled Docker stack writes the authoritative connection URL to a shared
// volume after rewriting the host to the internal `postgres` service, so the
// web process and the database agree even when the operator's DATABASE_URL
// names a different host. The file wins when present; otherwise fall back.
function connectionString(): string {
    const file = process.env.DATABASE_URL_FILE;
    if (file) {
        try {
            const text = readFileSync(file, "utf8").trim();
            if (text)
                return text;
        }
        catch { /* volume not mounted (bare metal); use the env var */ }
    }
    const value = process.env.DATABASE_URL;
    if (!value)
        throw new Error("DATABASE_URL is required. Configure PostgreSQL before starting Rayomand CMS.");
    return value;
}

function pool(): Pool {
    return state.ryPool ??= new Pool({ connectionString: connectionString(), max: 10, connectionTimeoutMillis: 10000 });
}
async function initialize(): Promise<void> {
    if (!state.ryMigration) {
        state.ryMigration = (async () => {
            const client = await pool().connect();
            try {
                await client.query("BEGIN");
                await client.query("SELECT pg_advisory_xact_lock(7845231)");
                await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
                const applied = await client.query("SELECT version FROM schema_migrations WHERE version=1");
                if (!applied.rowCount) {
                    await client.query(schema);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (1)");
                }
                const orderAccess = await client.query("SELECT version FROM schema_migrations WHERE version=2");
                if (!orderAccess.rowCount) {
                    await client.query("ALTER TABLE orders ADD COLUMN access_token TEXT NOT NULL DEFAULT ''");
                    await client.query("INSERT INTO schema_migrations (version) VALUES (2)");
                }
                const dcApplied = await client.query("SELECT version FROM schema_migrations WHERE version=3");
                if (!dcApplied.rowCount) {
                    await client.query("ALTER TABLE revisions ADD COLUMN IF NOT EXISTS moderation_state TEXT");
                    await client.query(MODELING_SCHEMA);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (3)");
                }
                const v4Applied = await client.query("SELECT version FROM schema_migrations WHERE version=4");
                if (!v4Applied.rowCount) {
                    await client.query("ALTER TABLE model_content_types ADD COLUMN IF NOT EXISTS entity_type TEXT NOT NULL DEFAULT 'custom'");
                    await client.query("ALTER TABLE model_entity_bundles ADD COLUMN IF NOT EXISTS entity_type TEXT NOT NULL DEFAULT ''");
                    await client.query("ALTER TABLE model_field_values ADD COLUMN IF NOT EXISTS entity_type TEXT NOT NULL DEFAULT ''");
                    // Products are publishable but not revisionable: live-row
                    // moderation stores the current workflow state on the row.
                    await client.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS moderation_state TEXT");
                    await client.query("INSERT INTO schema_migrations (version) VALUES (4)");
                }
                const v5Applied = await client.query("SELECT version FROM schema_migrations WHERE version=5");
                if (!v5Applied.rowCount) {
                    // Old permalinks retained so a renamed slug can 301 to the
                    // current URL. Additive only; existing rows are untouched.
                    await client.query(`CREATE TABLE IF NOT EXISTS post_slug_history (
                        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                        post_id INTEGER NOT NULL,
                        slug TEXT UNIQUE NOT NULL,
                        created_at TEXT NOT NULL
                    )`);
                    await client.query("CREATE INDEX IF NOT EXISTS idx_slug_history_post ON post_slug_history(post_id)");
                    await client.query("CREATE INDEX IF NOT EXISTS idx_postmeta_post_key ON postmeta(post_id, key)");
                    await client.query("INSERT INTO schema_migrations (version) VALUES (5)");
                }
                const v6Applied = await client.query("SELECT version FROM schema_migrations WHERE version=6");
                if (!v6Applied.rowCount) {
                    // Physical-product commerce: dimensions, shipping/tax classes,
                    // destination-based shipping zones and location tax rates.
                    await client.query(`
                        ALTER TABLE products ADD COLUMN IF NOT EXISTS length TEXT NOT NULL DEFAULT '';
                        ALTER TABLE products ADD COLUMN IF NOT EXISTS width TEXT NOT NULL DEFAULT '';
                        ALTER TABLE products ADD COLUMN IF NOT EXISTS height TEXT NOT NULL DEFAULT '';
                        ALTER TABLE products ADD COLUMN IF NOT EXISTS shipping_class TEXT NOT NULL DEFAULT '';
                        ALTER TABLE products ADD COLUMN IF NOT EXISTS tax_class TEXT NOT NULL DEFAULT '';
                        ALTER TABLE order_items ADD COLUMN IF NOT EXISTS tax_class TEXT NOT NULL DEFAULT '';
                        ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_method TEXT NOT NULL DEFAULT '';
                        ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_method_title TEXT NOT NULL DEFAULT '';
                        ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_tax NUMERIC(18,4) NOT NULL DEFAULT 0;
                        ALTER TABLE orders ADD COLUMN IF NOT EXISTS tax_lines TEXT NOT NULL DEFAULT '[]';

                        CREATE TABLE IF NOT EXISTS shipping_classes (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            name TEXT NOT NULL,
                            slug TEXT UNIQUE NOT NULL,
                            description TEXT NOT NULL DEFAULT '',
                            created_at TEXT NOT NULL
                        );

                        CREATE TABLE IF NOT EXISTS shipping_zones (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            name TEXT NOT NULL,
                            zone_order INTEGER NOT NULL DEFAULT 0,
                            created_at TEXT NOT NULL,
                            updated_at TEXT NOT NULL
                        );

                        CREATE TABLE IF NOT EXISTS shipping_zone_locations (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            zone_id INTEGER NOT NULL,
                            location_type TEXT NOT NULL,
                            location_code TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_zone_locations_zone ON shipping_zone_locations(zone_id);
                        CREATE INDEX IF NOT EXISTS idx_zone_locations_code ON shipping_zone_locations(location_type, location_code);

                        CREATE TABLE IF NOT EXISTS shipping_zone_methods (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            zone_id INTEGER NOT NULL,
                            method_type TEXT NOT NULL DEFAULT 'flat_rate',
                            title TEXT NOT NULL DEFAULT '',
                            enabled INTEGER NOT NULL DEFAULT 1,
                            settings TEXT NOT NULL DEFAULT '{}',
                            method_order INTEGER NOT NULL DEFAULT 0
                        );
                        CREATE INDEX IF NOT EXISTS idx_zone_methods_zone ON shipping_zone_methods(zone_id);

                        CREATE TABLE IF NOT EXISTS tax_classes (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            name TEXT NOT NULL,
                            slug TEXT UNIQUE NOT NULL,
                            created_at TEXT NOT NULL
                        );

                        CREATE TABLE IF NOT EXISTS tax_rates (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            tax_class TEXT NOT NULL DEFAULT '',
                            country TEXT NOT NULL DEFAULT '',
                            state TEXT NOT NULL DEFAULT '',
                            postcode TEXT NOT NULL DEFAULT '',
                            city TEXT NOT NULL DEFAULT '',
                            rate NUMERIC(18,4) NOT NULL DEFAULT 0,
                            name TEXT NOT NULL DEFAULT '',
                            priority INTEGER NOT NULL DEFAULT 1,
                            compound INTEGER NOT NULL DEFAULT 0,
                            shipping INTEGER NOT NULL DEFAULT 1,
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_tax_rates_class ON tax_rates(tax_class);
                        CREATE INDEX IF NOT EXISTS idx_tax_rates_loc ON tax_rates(country, state);
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (6)");
                }
                const v7Applied = await client.query("SELECT version FROM schema_migrations WHERE version=7");
                if (!v7Applied.rowCount) {
                    // SMS newsletter contacts, archive, per-product settings, and
                    // bot/SMS retry queue.
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS sms_contacts (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            product_id INTEGER NOT NULL,
                            mobile TEXT NOT NULL,
                            groups TEXT NOT NULL DEFAULT '',
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_sms_contacts_product ON sms_contacts(product_id);
                        CREATE INDEX IF NOT EXISTS idx_sms_contacts_mobile ON sms_contacts(mobile);

                        CREATE TABLE IF NOT EXISTS sms_archive (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            post_id INTEGER NOT NULL DEFAULT 0,
                            post_type TEXT NOT NULL DEFAULT '',
                            type INTEGER NOT NULL DEFAULT 0,
                            reciever TEXT NOT NULL DEFAULT '',
                            message TEXT NOT NULL DEFAULT '',
                            sender TEXT NOT NULL DEFAULT '',
                            result TEXT NOT NULL DEFAULT '',
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_sms_archive_post ON sms_archive(post_type, post_id);
                        CREATE INDEX IF NOT EXISTS idx_sms_archive_created ON sms_archive(created_at);
                        CREATE INDEX IF NOT EXISTS idx_sms_archive_type ON sms_archive(type);

                        CREATE TABLE IF NOT EXISTS sms_product_meta (
                            product_id INTEGER NOT NULL,
                            key TEXT NOT NULL,
                            value TEXT NOT NULL DEFAULT '',
                            PRIMARY KEY (product_id, key)
                        );

                        CREATE TABLE IF NOT EXISTS sms_queue (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            channel TEXT NOT NULL DEFAULT 'bot',
                            payload TEXT NOT NULL DEFAULT '{}',
                            attempts INTEGER NOT NULL DEFAULT 0,
                            run_at TEXT NOT NULL,
                            status TEXT NOT NULL DEFAULT 'pending',
                            last_error TEXT NOT NULL DEFAULT '',
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_sms_queue_run ON sms_queue(status, run_at);

                        ALTER TABLE orders ADD COLUMN IF NOT EXISTS sms_opt_in INTEGER NOT NULL DEFAULT 1;
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (7)");
                }
                const v8Applied = await client.query("SELECT version FROM schema_migrations WHERE version=8");
                if (!v8Applied.rowCount) {
                    // Access: OTP login/registration, block list, and per-user auth fields.
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS access_otp (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            user_id INTEGER,
                            identifier TEXT NOT NULL,
                            code TEXT NOT NULL,
                            ip_address TEXT,
                            attempts INTEGER NOT NULL DEFAULT 0,
                            type TEXT NOT NULL DEFAULT 'login',
                            channels TEXT NOT NULL DEFAULT '{}',
                            expires_at TEXT NOT NULL,
                            verified_at TEXT
                        );
                        CREATE INDEX IF NOT EXISTS idx_access_otp_identifier ON access_otp(identifier, expires_at);
                        CREATE INDEX IF NOT EXISTS idx_access_otp_ip ON access_otp(ip_address);

                        CREATE TABLE IF NOT EXISTS access_blocks (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            identifier TEXT UNIQUE NOT NULL,
                            blocked_by INTEGER,
                            blocked_until TEXT,
                            created_at TEXT NOT NULL
                        );

                        ALTER TABLE users ADD COLUMN IF NOT EXISTS mobile TEXT;
                        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_mobile_lower ON users(lower(mobile)) WHERE mobile IS NOT NULL AND mobile <> '';
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (8)");
                }
                const v9Applied = await client.query("SELECT version FROM schema_migrations WHERE version=9");
                if (!v9Applied.rowCount) {
                    // Password-reset keys use a hash plus short, single-use expiry.
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS access_password_resets (
                            user_id INTEGER PRIMARY KEY,
                            key_hash TEXT NOT NULL,
                            expires_at TEXT NOT NULL,
                            created_at TEXT NOT NULL
                        );
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (9)");
                }
                const v10Applied = await client.query("SELECT version FROM schema_migrations WHERE version=10");
                if (!v10Applied.rowCount) {
                    // Neutral naming migration: rename legacy reverse-engineered
                    // table names in place, add a per-user meta table, and move
                    // legacy option keys onto their neutral names.
                    await client.query(`
                        DO $$
                        BEGIN
                            IF to_regclass('public.pinova_otp') IS NOT NULL AND to_regclass('public.access_otp') IS NULL THEN
                                ALTER TABLE pinova_otp RENAME TO access_otp;
                            END IF;
                            IF to_regclass('public.pinova_blocks') IS NOT NULL AND to_regclass('public.access_blocks') IS NULL THEN
                                ALTER TABLE pinova_blocks RENAME TO access_blocks;
                            END IF;
                            IF to_regclass('public.pinova_password_resets') IS NOT NULL AND to_regclass('public.access_password_resets') IS NULL THEN
                                ALTER TABLE pinova_password_resets RENAME TO access_password_resets;
                            END IF;
                            IF to_regclass('public.dc_content_types') IS NOT NULL AND to_regclass('public.model_content_types') IS NULL THEN
                                ALTER TABLE dc_content_types RENAME TO model_content_types;
                            END IF;
                            IF to_regclass('public.dc_fields') IS NOT NULL AND to_regclass('public.model_fields') IS NULL THEN
                                ALTER TABLE dc_fields RENAME TO model_fields;
                            END IF;
                            IF to_regclass('public.dc_entity_bundles') IS NOT NULL AND to_regclass('public.model_entity_bundles') IS NULL THEN
                                ALTER TABLE dc_entity_bundles RENAME TO model_entity_bundles;
                            END IF;
                            IF to_regclass('public.dc_field_values') IS NOT NULL AND to_regclass('public.model_field_values') IS NULL THEN
                                ALTER TABLE dc_field_values RENAME TO model_field_values;
                            END IF;
                            IF to_regclass('public.dc_workflows') IS NOT NULL AND to_regclass('public.model_workflows') IS NULL THEN
                                ALTER TABLE dc_workflows RENAME TO model_workflows;
                            END IF;
                            IF to_regclass('public.dc_workflow_states') IS NOT NULL AND to_regclass('public.model_workflow_states') IS NULL THEN
                                ALTER TABLE dc_workflow_states RENAME TO model_workflow_states;
                            END IF;
                            IF to_regclass('public.dc_workflow_transitions') IS NOT NULL AND to_regclass('public.model_workflow_transitions') IS NULL THEN
                                ALTER TABLE dc_workflow_transitions RENAME TO model_workflow_transitions;
                            END IF;
                            IF to_regclass('public.dc_config_snapshots') IS NOT NULL AND to_regclass('public.model_config_snapshots') IS NULL THEN
                                ALTER TABLE dc_config_snapshots RENAME TO model_config_snapshots;
                            END IF;
                            IF to_regclass('public.dc_views') IS NOT NULL AND to_regclass('public.model_views') IS NULL THEN
                                ALTER TABLE dc_views RENAME TO model_views;
                            END IF;
                        END $$;

                        CREATE TABLE IF NOT EXISTS user_meta (
                            user_id INTEGER NOT NULL,
                            key TEXT NOT NULL,
                            value TEXT NOT NULL DEFAULT '',
                            PRIMARY KEY (user_id, key)
                        );
                        CREATE INDEX IF NOT EXISTS idx_user_meta_key_value ON user_meta(key, value);

                        INSERT INTO options (name,value)
                            SELECT 'shop_settings', value FROM options WHERE name='woo_settings'
                            ON CONFLICT (name) DO NOTHING;
                        DELETE FROM options WHERE name='woo_settings';
                        INSERT INTO options (name,value)
                            SELECT 'downloads_settings', value FROM options WHERE name='somdn_settings'
                            ON CONFLICT (name) DO NOTHING;
                        DELETE FROM options WHERE name='somdn_settings';
                        INSERT INTO options (name,value)
                            SELECT 'access_general', value FROM options WHERE name='pinova_general'
                            ON CONFLICT (name) DO NOTHING;
                        DELETE FROM options WHERE name='pinova_general';
                        INSERT INTO options (name,value)
                            SELECT 'access_sms', value FROM options WHERE name='pinova_sms'
                            ON CONFLICT (name) DO NOTHING;
                        DELETE FROM options WHERE name='pinova_sms';
                        UPDATE options SET name = 'access_login_method_' || substring(name from 'pinova_login_method_(.*)')
                            WHERE name LIKE 'pinova_login_method_%';
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (10)");
                }
                const v11Applied = await client.query("SELECT version FROM schema_migrations WHERE version=11");
                if (!v11Applied.rowCount) {
                    // Mail stack control plane: settings, domains, mailboxes,
                    // desired DNS state, short-lived webmail SSO tokens and an
                    // audit log. Table names are neutral and carry no
                    // source-project identifiers.
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS mail_settings (
                            id INTEGER PRIMARY KEY DEFAULT 1,
                            server_url TEXT NOT NULL DEFAULT '',
                            admin_identifier TEXT NOT NULL DEFAULT '',
                            admin_secret TEXT NOT NULL DEFAULT '',
                            management_token TEXT NOT NULL DEFAULT '',
                            webmail_url TEXT NOT NULL DEFAULT '',
                            public_hostname TEXT NOT NULL DEFAULT '',
                            mail_hostname TEXT NOT NULL DEFAULT '',
                            default_quota_mb INTEGER NOT NULL DEFAULT 2048,
                            dns_provider TEXT NOT NULL DEFAULT 'cloudflare',
                            dns_token TEXT NOT NULL DEFAULT '',
                            dns_zone_id TEXT NOT NULL DEFAULT '',
                            dns_auto INTEGER NOT NULL DEFAULT 0,
                            updated_at TEXT NOT NULL,
                            CONSTRAINT mail_settings_singleton CHECK (id = 1)
                        );

                        CREATE TABLE IF NOT EXISTS mail_domains (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            name TEXT UNIQUE NOT NULL,
                            remote_id TEXT NOT NULL DEFAULT '',
                            dkim_selector TEXT NOT NULL DEFAULT 'mail',
                            dkim_public_key TEXT NOT NULL DEFAULT '',
                            dns_zone_id TEXT NOT NULL DEFAULT '',
                            dns_synced_at TEXT,
                            catch_all TEXT NOT NULL DEFAULT '',
                            enabled INTEGER NOT NULL DEFAULT 1,
                            created_at TEXT NOT NULL
                        );

                        CREATE TABLE IF NOT EXISTS mail_accounts (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            domain_id INTEGER NOT NULL,
                            address TEXT UNIQUE NOT NULL,
                            local_part TEXT NOT NULL,
                            display_name TEXT NOT NULL DEFAULT '',
                            remote_id TEXT NOT NULL DEFAULT '',
                            secret_enc TEXT NOT NULL DEFAULT '',
                            quota_mb INTEGER NOT NULL DEFAULT 0,
                            linked_user_id INTEGER,
                            enabled INTEGER NOT NULL DEFAULT 1,
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_mail_accounts_domain ON mail_accounts(domain_id);
                        CREATE INDEX IF NOT EXISTS idx_mail_accounts_user ON mail_accounts(linked_user_id);

                        CREATE TABLE IF NOT EXISTS mail_dns_records (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            domain_id INTEGER NOT NULL,
                            record_type TEXT NOT NULL,
                            name TEXT NOT NULL,
                            content TEXT NOT NULL DEFAULT '',
                            priority INTEGER,
                            proxied INTEGER NOT NULL DEFAULT 0,
                            ttl INTEGER NOT NULL DEFAULT 1,
                            managed INTEGER NOT NULL DEFAULT 1,
                            remote_id TEXT NOT NULL DEFAULT '',
                            status TEXT NOT NULL DEFAULT 'pending',
                            last_error TEXT NOT NULL DEFAULT '',
                            updated_at TEXT NOT NULL,
                            UNIQUE (domain_id, record_type, name, content)
                        );
                        CREATE INDEX IF NOT EXISTS idx_mail_dns_domain ON mail_dns_records(domain_id);

                        CREATE TABLE IF NOT EXISTS mail_sso_tokens (
                            token TEXT PRIMARY KEY,
                            account_id INTEGER NOT NULL,
                            address TEXT NOT NULL,
                            secret_enc TEXT NOT NULL DEFAULT '',
                            expires_at TEXT NOT NULL,
                            used_at TEXT,
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_mail_sso_expiry ON mail_sso_tokens(expires_at);

                        CREATE TABLE IF NOT EXISTS mail_events (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            category TEXT NOT NULL DEFAULT '',
                            level TEXT NOT NULL DEFAULT 'info',
                            message TEXT NOT NULL DEFAULT '',
                            detail TEXT NOT NULL DEFAULT '',
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_mail_events_created ON mail_events(created_at);
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (11)");
                }
                const v12Applied = await client.query("SELECT version FROM schema_migrations WHERE version=12");
                if (!v12Applied.rowCount) {
                    // Local mail engine. The CMS now owns the mailbox itself, so the
                    // remote-server identifiers and the SSO bridge table are gone.
                    // Message bodies live on disk; only routing metadata is in SQL.
                    await client.query(`
                        ALTER TABLE mail_settings DROP COLUMN IF EXISTS server_url;
                        ALTER TABLE mail_settings DROP COLUMN IF EXISTS admin_identifier;
                        ALTER TABLE mail_settings DROP COLUMN IF EXISTS admin_secret;
                        ALTER TABLE mail_settings DROP COLUMN IF EXISTS management_token;
                        ALTER TABLE mail_settings DROP COLUMN IF EXISTS webmail_url;
                        ALTER TABLE mail_settings ADD COLUMN IF NOT EXISTS max_message_mb INTEGER NOT NULL DEFAULT 25;
                        ALTER TABLE mail_settings ADD COLUMN IF NOT EXISTS spam_action TEXT NOT NULL DEFAULT 'mark';
                        ALTER TABLE mail_settings ADD COLUMN IF NOT EXISTS tls_cert TEXT NOT NULL DEFAULT '';
                        ALTER TABLE mail_settings ADD COLUMN IF NOT EXISTS tls_key TEXT NOT NULL DEFAULT '';
                        ALTER TABLE mail_settings ADD COLUMN IF NOT EXISTS tls_expires_at TEXT NOT NULL DEFAULT '';

                        ALTER TABLE mail_domains DROP COLUMN IF EXISTS remote_id;
                        ALTER TABLE mail_domains ADD COLUMN IF NOT EXISTS dkim_private_key TEXT NOT NULL DEFAULT '';

                        ALTER TABLE mail_accounts DROP COLUMN IF EXISTS remote_id;
                        ALTER TABLE mail_accounts DROP COLUMN IF EXISTS secret_enc;
                        ALTER TABLE mail_accounts ADD COLUMN IF NOT EXISTS password_hash TEXT NOT NULL DEFAULT '';

                        DROP TABLE IF EXISTS mail_sso_tokens;

                        CREATE TABLE IF NOT EXISTS mail_folders (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            account_id INTEGER NOT NULL,
                            name TEXT NOT NULL,
                            special_use TEXT NOT NULL DEFAULT '',
                            uidvalidity BIGINT NOT NULL,
                            uidnext BIGINT NOT NULL DEFAULT 1,
                            subscribed INTEGER NOT NULL DEFAULT 1,
                            created_at TEXT NOT NULL,
                            UNIQUE (account_id, name)
                        );
                        CREATE INDEX IF NOT EXISTS idx_mail_folders_account ON mail_folders(account_id);

                        CREATE TABLE IF NOT EXISTS mail_messages (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            account_id INTEGER NOT NULL,
                            folder_id INTEGER NOT NULL,
                            uid BIGINT NOT NULL,
                            message_id TEXT NOT NULL DEFAULT '',
                            in_reply_to TEXT NOT NULL DEFAULT '',
                            thread_refs TEXT NOT NULL DEFAULT '',
                            sender_name TEXT NOT NULL DEFAULT '',
                            sender_addr TEXT NOT NULL DEFAULT '',
                            to_addrs TEXT NOT NULL DEFAULT '',
                            cc_addrs TEXT NOT NULL DEFAULT '',
                            bcc_addrs TEXT NOT NULL DEFAULT '',
                            reply_to TEXT NOT NULL DEFAULT '',
                            subject TEXT NOT NULL DEFAULT '',
                            sent_at TEXT NOT NULL,
                            size INTEGER NOT NULL DEFAULT 0,
                            raw_path TEXT NOT NULL,
                            snippet TEXT NOT NULL DEFAULT '',
                            has_attachments INTEGER NOT NULL DEFAULT 0,
                            seen INTEGER NOT NULL DEFAULT 0,
                            flagged INTEGER NOT NULL DEFAULT 0,
                            answered INTEGER NOT NULL DEFAULT 0,
                            draft INTEGER NOT NULL DEFAULT 0,
                            deleted INTEGER NOT NULL DEFAULT 0,
                            recent INTEGER NOT NULL DEFAULT 1,
                            spam_score DOUBLE PRECISION NOT NULL DEFAULT 0,
                            auth_results TEXT NOT NULL DEFAULT '',
                            created_at TEXT NOT NULL,
                            UNIQUE (folder_id, uid)
                        );
                        CREATE INDEX IF NOT EXISTS idx_mail_messages_folder ON mail_messages(folder_id, uid);
                        CREATE INDEX IF NOT EXISTS idx_mail_messages_account ON mail_messages(account_id, id);
                        CREATE INDEX IF NOT EXISTS idx_mail_messages_thread ON mail_messages(account_id, message_id);

                        CREATE TABLE IF NOT EXISTS mail_outbox (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            account_id INTEGER NOT NULL,
                            envelope_from TEXT NOT NULL,
                            envelope_to TEXT NOT NULL,
                            raw_path TEXT NOT NULL,
                            status TEXT NOT NULL DEFAULT 'queued',
                            attempts INTEGER NOT NULL DEFAULT 0,
                            next_attempt_at TEXT NOT NULL,
                            last_error TEXT NOT NULL DEFAULT '',
                            created_at TEXT NOT NULL,
                            sent_at TEXT
                        );
                        CREATE INDEX IF NOT EXISTS idx_mail_outbox_due ON mail_outbox(status, next_attempt_at);
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (12)");
                }
                const v13Applied = await client.query("SELECT version FROM schema_migrations WHERE version=13");
                if (!v13Applied.rowCount) {
                    // Webmail keeps its own session cookie, separate from the CMS
                    // login, so mailbox access is granted only after the mailbox
                    // password is entered.
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS mail_web_sessions (
                            id TEXT PRIMARY KEY,
                            account_id INTEGER NOT NULL,
                            expires_at TEXT NOT NULL,
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_mail_web_sessions_expiry ON mail_web_sessions(expires_at);
                        CREATE INDEX IF NOT EXISTS idx_mail_web_sessions_account ON mail_web_sessions(account_id);
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (13)");
                }
                const v14Applied = await client.query("SELECT version FROM schema_migrations WHERE version=14");
                if (!v14Applied.rowCount) {
                    // Theme delivery: packs and licenses are stored in `options`,
                    // but bundle downloads are logged so an operator can audit
                    // which serial/theme was fetched from the vendor.
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS theme_asset_logs (
                            id SERIAL PRIMARY KEY,
                            theme TEXT NOT NULL,
                            kind TEXT NOT NULL,
                            ip TEXT NOT NULL DEFAULT '',
                            agent TEXT NOT NULL DEFAULT '',
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_theme_asset_logs_theme ON theme_asset_logs(theme, id DESC);
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (14)");
                }
                const v15Applied = await client.query("SELECT version FROM schema_migrations WHERE version=15");
                if (!v15Applied.rowCount) {
                    // Phase 0 foundations: API tokens for the mobile app, the
                    // notification feed it polls, its device registrations, the
                    // record of installed frontend packages, and the list of
                    // remote sites an app manages.
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS api_tokens (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                            name TEXT NOT NULL DEFAULT '',
                            kind TEXT NOT NULL DEFAULT 'mobile',
                            token_hash TEXT NOT NULL UNIQUE,
                            scopes TEXT NOT NULL DEFAULT '',
                            expires_at TEXT,
                            last_used_at TEXT,
                            revoked_at TEXT,
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id);

                        CREATE TABLE IF NOT EXISTS notifications (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                            kind TEXT NOT NULL,
                            level TEXT NOT NULL DEFAULT 'info',
                            title TEXT NOT NULL,
                            body TEXT NOT NULL DEFAULT '',
                            url TEXT NOT NULL DEFAULT '',
                            dedupe_key TEXT NOT NULL DEFAULT '',
                            read_at TEXT,
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, id DESC);
                        CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at);

                        CREATE TABLE IF NOT EXISTS device_tokens (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                            device_id TEXT NOT NULL,
                            platform TEXT NOT NULL DEFAULT 'android',
                            label TEXT NOT NULL DEFAULT '',
                            app_version TEXT NOT NULL DEFAULT '',
                            last_seen_at TEXT NOT NULL,
                            created_at TEXT NOT NULL,
                            UNIQUE (user_id, device_id)
                        );
                        CREATE INDEX IF NOT EXISTS idx_device_tokens_user ON device_tokens(user_id);

                        CREATE TABLE IF NOT EXISTS theme_installations (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            slug TEXT NOT NULL,
                            install_class TEXT NOT NULL DEFAULT 't1',
                            package_hash TEXT NOT NULL DEFAULT '',
                            serial TEXT NOT NULL DEFAULT '',
                            host TEXT NOT NULL DEFAULT '',
                            fingerprint TEXT NOT NULL DEFAULT '',
                            source TEXT NOT NULL DEFAULT 'vendor',
                            status TEXT NOT NULL DEFAULT 'installed',
                            detail TEXT NOT NULL DEFAULT '',
                            installed_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_theme_installations_slug ON theme_installations(slug, id DESC);

                        CREATE TABLE IF NOT EXISTS package_installs (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            slug TEXT NOT NULL,
                            install_class TEXT NOT NULL,
                            manifest TEXT NOT NULL DEFAULT '{}',
                            vendor TEXT NOT NULL DEFAULT '',
                            version TEXT NOT NULL DEFAULT '',
                            status TEXT NOT NULL DEFAULT 'installed',
                            log TEXT NOT NULL DEFAULT '',
                            installed_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_package_installs_slug ON package_installs(slug, id DESC);

                        CREATE TABLE IF NOT EXISTS server_sites (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            label TEXT NOT NULL DEFAULT '',
                            base_url TEXT NOT NULL,
                            fingerprint TEXT NOT NULL DEFAULT '',
                            last_version TEXT NOT NULL DEFAULT '',
                            last_seen_at TEXT,
                            created_at TEXT NOT NULL
                        );
                        CREATE UNIQUE INDEX IF NOT EXISTS idx_server_sites_url ON server_sites(base_url);
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (15)");
                }
                const v16Applied = await client.query("SELECT version FROM schema_migrations WHERE version=16");
                if (!v16Applied.rowCount) {
                    // Multilingual content. Each translatable object carries a
                    // language slug plus a translation-group id shared by all of
                    // its translations, which is what the switcher and hreflang
                    // resolve against. Slugs become unique per language instead
                    // of globally so "about" can exist in en and fa.
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS languages (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            name TEXT NOT NULL,
                            slug TEXT UNIQUE NOT NULL,
                            locale TEXT NOT NULL,
                            is_rtl INTEGER NOT NULL DEFAULT 0,
                            flag_code TEXT NOT NULL DEFAULT '',
                            position INTEGER NOT NULL DEFAULT 0,
                            active INTEGER NOT NULL DEFAULT 1,
                            created_at TEXT NOT NULL
                        );

                        CREATE TABLE IF NOT EXISTS language_strings (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            language_id INTEGER NOT NULL,
                            context TEXT NOT NULL DEFAULT '',
                            source TEXT NOT NULL,
                            translation TEXT NOT NULL DEFAULT '',
                            UNIQUE (language_id, context, source)
                        );
                        CREATE INDEX IF NOT EXISTS idx_language_strings_lang ON language_strings(language_id);

                        ALTER TABLE posts ADD COLUMN IF NOT EXISTS lang TEXT NOT NULL DEFAULT '';
                        ALTER TABLE posts ADD COLUMN IF NOT EXISTS translation_id INTEGER NOT NULL DEFAULT 0;
                        ALTER TABLE terms ADD COLUMN IF NOT EXISTS lang TEXT NOT NULL DEFAULT '';
                        ALTER TABLE terms ADD COLUMN IF NOT EXISTS translation_id INTEGER NOT NULL DEFAULT 0;
                        ALTER TABLE media ADD COLUMN IF NOT EXISTS lang TEXT NOT NULL DEFAULT '';
                        ALTER TABLE media ADD COLUMN IF NOT EXISTS translation_id INTEGER NOT NULL DEFAULT 0;

                        CREATE INDEX IF NOT EXISTS idx_posts_lang ON posts(lang);
                        CREATE INDEX IF NOT EXISTS idx_posts_translation ON posts(translation_id);
                        CREATE INDEX IF NOT EXISTS idx_terms_lang ON terms(lang);
                        CREATE INDEX IF NOT EXISTS idx_media_lang ON media(lang);

                        -- Existing rows all belong to the site's original language;
                        -- the model backfills the slug on first read.
                        UPDATE posts SET translation_id = id WHERE translation_id = 0;
                        UPDATE terms SET translation_id = id WHERE translation_id = 0;
                        UPDATE media SET translation_id = id WHERE translation_id = 0;
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (16)");
                }
                const v17Applied = await client.query("SELECT version FROM schema_migrations WHERE version=17");
                if (!v17Applied.rowCount) {
                    // Machine translation, string translation, translated URL
                    // slugs, per-language capabilities and locale fallback.
                    await client.query(`
                        -- Configured machine-translation providers. A row can be a
                        -- built-in vendor (deepl) or any OpenAI-compatible LLM the
                        -- owner points the CMS at with a base URL + model.
                        CREATE TABLE IF NOT EXISTS translation_services (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            slug TEXT UNIQUE NOT NULL,
                            name TEXT NOT NULL,
                            kind TEXT NOT NULL DEFAULT 'llm',
                            base_url TEXT NOT NULL DEFAULT '',
                            api_key TEXT NOT NULL DEFAULT '',
                            model TEXT NOT NULL DEFAULT '',
                            settings TEXT NOT NULL DEFAULT '{}',
                            active INTEGER NOT NULL DEFAULT 1,
                            is_default INTEGER NOT NULL DEFAULT 0,
                            created_at TEXT NOT NULL
                        );

                        -- Running character usage per service, like DeepL's
                        -- character_count / character_limit.
                        CREATE TABLE IF NOT EXISTS translation_usage (
                            service_id INTEGER PRIMARY KEY,
                            character_count INTEGER NOT NULL DEFAULT 0,
                            updated_at TEXT NOT NULL DEFAULT ''
                        );

                        -- Per-language fallback chain (locale-fallback). When a UI
                        -- string is missing in a language, its fallbacks are tried
                        -- in order before the source string is shown.
                        CREATE TABLE IF NOT EXISTS language_fallbacks (
                            language_id INTEGER NOT NULL,
                            fallback_slug TEXT NOT NULL,
                            position INTEGER NOT NULL DEFAULT 0,
                            PRIMARY KEY (language_id, fallback_slug)
                        );

                        -- Per-language URL slug overrides (translate-slugs). Lets
                        -- "category" become "دسته" in Persian, etc.
                        CREATE TABLE IF NOT EXISTS slug_translations (
                            language_id INTEGER NOT NULL,
                            kind TEXT NOT NULL,
                            source TEXT NOT NULL,
                            translation TEXT NOT NULL DEFAULT '',
                            PRIMARY KEY (language_id, kind, source)
                        );

                        -- Per-language authoring capabilities (Capabilities).
                        -- A translator scoped to some languages may only edit
                        -- content in those languages. Empty = unrestricted.
                        CREATE TABLE IF NOT EXISTS user_languages (
                            user_id INTEGER NOT NULL,
                            language_slug TEXT NOT NULL,
                            can_translate INTEGER NOT NULL DEFAULT 1,
                            PRIMARY KEY (user_id, language_slug)
                        );

                        -- XLIFF/PO import jobs. Stores the parsed entries so the
                        -- UI can preview before applying, then apply selectively.
                        CREATE TABLE IF NOT EXISTS translation_imports (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            filename TEXT NOT NULL DEFAULT '',
                            format TEXT NOT NULL DEFAULT 'xliff',
                            source_lang TEXT NOT NULL DEFAULT '',
                            target_lang TEXT NOT NULL DEFAULT '',
                            entries TEXT NOT NULL DEFAULT '[]',
                            status TEXT NOT NULL DEFAULT 'pending',
                            created_at TEXT NOT NULL
                        );

                        CREATE INDEX IF NOT EXISTS idx_translation_services_active ON translation_services(active);
                        CREATE INDEX IF NOT EXISTS idx_slug_translations_lang ON slug_translations(language_id);
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (17)");
                }
                const v18Applied = await client.query("SELECT version FROM schema_migrations WHERE version=18");
                if (!v18Applied.rowCount) {
                    // Support tickets and the public contact inbox.
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS tickets (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                            subject TEXT NOT NULL,
                            status TEXT NOT NULL DEFAULT 'open',
                            priority TEXT NOT NULL DEFAULT 'normal',
                            order_id INTEGER NOT NULL DEFAULT 0,
                            assigned_to INTEGER NOT NULL DEFAULT 0,
                            last_reply_at TEXT,
                            created_at TEXT NOT NULL,
                            updated_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_tickets_user ON tickets(user_id, updated_at DESC);
                        CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status, updated_at DESC);

                        CREATE TABLE IF NOT EXISTS ticket_messages (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
                            author_id INTEGER NOT NULL DEFAULT 0,
                            author_role TEXT NOT NULL DEFAULT 'customer',
                            body TEXT NOT NULL,
                            attachment_ids TEXT NOT NULL DEFAULT '[]',
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket ON ticket_messages(ticket_id, id);

                        CREATE TABLE IF NOT EXISTS contact_messages (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            name TEXT NOT NULL,
                            email TEXT NOT NULL,
                            subject TEXT NOT NULL,
                            message TEXT NOT NULL,
                            ip TEXT NOT NULL DEFAULT '',
                            handled INTEGER NOT NULL DEFAULT 0,
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_contact_messages_created ON contact_messages(created_at DESC);
                        CREATE INDEX IF NOT EXISTS idx_contact_messages_handled ON contact_messages(handled);
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (18)");
                }
                const v19Applied = await client.query("SELECT version FROM schema_migrations WHERE version=19");
                if (!v19Applied.rowCount) {
                    // Referral codes and one-time signup attributions.
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS referral_codes (
                            code TEXT PRIMARY KEY,
                            user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
                            created_at TEXT NOT NULL
                        );
                        CREATE TABLE IF NOT EXISTS referral_attributions (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            code TEXT NOT NULL,
                            referrer_user_id INTEGER NOT NULL DEFAULT 0,
                            referred_user_id INTEGER NOT NULL UNIQUE,
                            source TEXT NOT NULL DEFAULT '',
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_referral_attr_code ON referral_attributions(code);
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (19)");
                }
                const v20Applied = await client.query("SELECT version FROM schema_migrations WHERE version=20");
                if (!v20Applied.rowCount) {
                    // Online-payment audit trail (orders.transaction_id stays
                    // authoritative; this records every gateway round-trip).
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS payment_attempts (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
                            provider TEXT NOT NULL,
                            authority TEXT NOT NULL DEFAULT '',
                            ref_id TEXT NOT NULL DEFAULT '',
                            amount NUMERIC(18,4) NOT NULL DEFAULT 0,
                            status TEXT NOT NULL DEFAULT 'pending',
                            request_payload TEXT NOT NULL DEFAULT '{}',
                            callback_payload TEXT NOT NULL DEFAULT '{}',
                            error TEXT NOT NULL DEFAULT '',
                            created_at TEXT NOT NULL,
                            verified_at TEXT
                        );
                        CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_attempts_authority
                            ON payment_attempts(provider, authority) WHERE authority <> '';
                        CREATE INDEX IF NOT EXISTS idx_payment_attempts_order ON payment_attempts(order_id, id DESC);
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (20)");
                }
                const v21Applied = await client.query("SELECT version FROM schema_migrations WHERE version=21");
                if (!v21Applied.rowCount) {
                    // Linked third-party identities (Telegram). Telegram-native
                    // accounts have no email/password, so relax those columns.
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS linked_identities (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                            provider TEXT NOT NULL,
                            provider_id TEXT NOT NULL,
                            username TEXT NOT NULL DEFAULT '',
                            avatar_url TEXT NOT NULL DEFAULT '',
                            created_at TEXT NOT NULL,
                            UNIQUE (provider, provider_id)
                        );
                        CREATE INDEX IF NOT EXISTS idx_linked_identities_user ON linked_identities(user_id);
                        ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_auth_at TEXT;
                        ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
                        ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (21)");
                }
                const v22Applied = await client.query("SELECT version FROM schema_migrations WHERE version=22");
                if (!v22Applied.rowCount) {
                    await client.query("ALTER TABLE linked_identities ADD COLUMN IF NOT EXISTS last_init_hash TEXT NOT NULL DEFAULT ''");
                    await client.query("INSERT INTO schema_migrations (version) VALUES (22)");
                }
                const v23Applied = await client.query("SELECT version FROM schema_migrations WHERE version=23");
                if (!v23Applied.rowCount) {
                    await client.query(`
                        UPDATE options SET value=CASE value
                            WHEN 'twentytwentyfive' THEN 'meadow'
                            WHEN 'twentytwentyfour' THEN 'sandstone'
                            WHEN 'twentytwentythree' THEN 'evening'
                            ELSE value END
                        WHERE name='theme';

                        DO $packs$
                        BEGIN
                            UPDATE options
                            SET value=COALESCE((
                                SELECT jsonb_agg(
                                    CASE WHEN item ? 'slug' AND item->>'slug' IS NOT NULL THEN jsonb_set(
                                        item,'{slug}',to_jsonb(CASE item->>'slug'
                                            WHEN 'twentytwentyfive' THEN 'meadow'
                                            WHEN 'twentytwentyfour' THEN 'sandstone'
                                            WHEN 'twentytwentythree' THEN 'evening'
                                            ELSE item->>'slug' END)
                                    ) ELSE item END
                                )
                                FROM jsonb_array_elements(value::jsonb) AS item
                            ), '[]'::jsonb)::text
                            WHERE name='theme_packs' AND jsonb_typeof(value::jsonb)='array';
                        EXCEPTION WHEN invalid_text_representation THEN
                            NULL;
                        END $packs$;

                        DO $licenses$
                        BEGIN
                            UPDATE options
                            SET value=COALESCE((
                                SELECT jsonb_agg(
                                    CASE WHEN item ? 'theme' AND item->>'theme' IS NOT NULL THEN jsonb_set(
                                        item,'{theme}',to_jsonb(CASE item->>'theme'
                                            WHEN 'twentytwentyfive' THEN 'meadow'
                                            WHEN 'twentytwentyfour' THEN 'sandstone'
                                            WHEN 'twentytwentythree' THEN 'evening'
                                            ELSE item->>'theme' END)
                                    ) ELSE item END
                                )
                                FROM jsonb_array_elements(value::jsonb) AS item
                            ), '[]'::jsonb)::text
                            WHERE name='theme_licenses' AND jsonb_typeof(value::jsonb)='array';
                        EXCEPTION WHEN invalid_text_representation THEN
                            NULL;
                        END $licenses$;

                        DO $indexes$
                        BEGIN
                            IF to_regclass('public.idx_dc_bundle_type') IS NOT NULL AND to_regclass('public.idx_model_bundle_type') IS NULL THEN
                                ALTER INDEX idx_dc_bundle_type RENAME TO idx_model_bundle_type;
                            END IF;
                            IF to_regclass('public.idx_dc_values_entity') IS NOT NULL AND to_regclass('public.idx_model_values_entity') IS NULL THEN
                                ALTER INDEX idx_dc_values_entity RENAME TO idx_model_values_entity;
                            END IF;
                            IF to_regclass('public.idx_dc_values_field') IS NOT NULL AND to_regclass('public.idx_model_values_field') IS NULL THEN
                                ALTER INDEX idx_dc_values_field RENAME TO idx_model_values_field;
                            END IF;
                            IF to_regclass('public.idx_dc_wf_states_workflow') IS NOT NULL AND to_regclass('public.idx_model_wf_states_workflow') IS NULL THEN
                                ALTER INDEX idx_dc_wf_states_workflow RENAME TO idx_model_wf_states_workflow;
                            END IF;
                            IF to_regclass('public.idx_dc_wf_trans_workflow') IS NOT NULL AND to_regclass('public.idx_model_wf_trans_workflow') IS NULL THEN
                                ALTER INDEX idx_dc_wf_trans_workflow RENAME TO idx_model_wf_trans_workflow;
                            END IF;
                        END $indexes$;
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (23)");
                }
                const v24Applied = await client.query("SELECT version FROM schema_migrations WHERE version=24");
                if (!v24Applied.rowCount) {
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS telegram_init_replays (
                            payload_hash TEXT PRIMARY KEY,
                            telegram_id TEXT NOT NULL,
                            user_id INTEGER,
                            purpose TEXT NOT NULL,
                            expires_at TIMESTAMPTZ NOT NULL,
                            created_at TEXT NOT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_telegram_init_replays_expiry ON telegram_init_replays(expires_at);
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (24)");
                }
                const v25Applied = await client.query("SELECT version FROM schema_migrations WHERE version=25");
                if (!v25Applied.rowCount) {
                    await client.query(`
                        ALTER TABLE access_otp ADD COLUMN IF NOT EXISTS created_at TEXT NOT NULL DEFAULT '';
                        ALTER TABLE access_otp ADD COLUMN IF NOT EXISTS client_hash TEXT NOT NULL DEFAULT '';
                        ALTER TABLE access_otp ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT '';
                        CREATE INDEX IF NOT EXISTS idx_access_otp_device_scope
                            ON access_otp(identifier, client_hash, scope, expires_at);
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (25)");
                }
                const v26Applied = await client.query("SELECT version FROM schema_migrations WHERE version=26");
                if (!v26Applied.rowCount) {
                    await client.query(`
                        ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS idempotency_key TEXT NOT NULL DEFAULT '';
                        ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS redirect_url TEXT NOT NULL DEFAULT '';
                        ALTER TABLE order_refunds ADD COLUMN IF NOT EXISTS idempotency_key TEXT NOT NULL DEFAULT '';
                        ALTER TABLE orders ADD COLUMN IF NOT EXISTS coupon_id INTEGER REFERENCES coupons(id) ON DELETE SET NULL;
                        ALTER TABLE orders ADD COLUMN IF NOT EXISTS coupon_usage_state TEXT NOT NULL DEFAULT '';
                        CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_attempts_idempotency
                            ON payment_attempts(order_id, idempotency_key) WHERE idempotency_key <> '';
                        CREATE UNIQUE INDEX IF NOT EXISTS idx_order_refunds_idempotency
                            ON order_refunds(order_id, idempotency_key) WHERE idempotency_key <> '';
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (26)");
                }
                const v27Applied = await client.query("SELECT version FROM schema_migrations WHERE version=27");
                if (!v27Applied.rowCount) {
                    // Legacy staff events were customer-visible broadcasts.
                    await client.query("DELETE FROM notifications WHERE user_id IS NULL AND kind IN ('comment','ticket.customer_reply','order','order.paid')");
                    await client.query("INSERT INTO schema_migrations (version) VALUES (27)");
                }
                const v28Applied = await client.query("SELECT version FROM schema_migrations WHERE version=28");
                if (!v28Applied.rowCount) {
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS ticket_reads (
                            ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
                            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                            last_read_message_id INTEGER NOT NULL DEFAULT 0,
                            read_at TEXT NOT NULL,
                            PRIMARY KEY (ticket_id, user_id)
                        );
                        CREATE INDEX IF NOT EXISTS idx_ticket_reads_user ON ticket_reads(user_id, ticket_id);
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (28)");
                }
                const v29Applied = await client.query("SELECT version FROM schema_migrations WHERE version=29");
                if (!v29Applied.rowCount) {
                    await client.query("CREATE INDEX IF NOT EXISTS idx_contact_messages_ip_created ON contact_messages(ip, created_at DESC)");
                    await client.query("INSERT INTO schema_migrations (version) VALUES (29)");
                }
                const v30Applied = await client.query("SELECT version FROM schema_migrations WHERE version=30");
                if (!v30Applied.rowCount) {
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS order_event_deliveries (
                            order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
                            event TEXT NOT NULL,
                            channel TEXT NOT NULL,
                            status TEXT NOT NULL DEFAULT 'pending',
                            attempts INTEGER NOT NULL DEFAULT 0,
                            claimed_at TEXT,
                            completed_at TEXT,
                            error TEXT NOT NULL DEFAULT '',
                            created_at TEXT NOT NULL,
                            PRIMARY KEY (order_id, event, channel)
                        );
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (30)");
                }
                const v31Applied = await client.query("SELECT version FROM schema_migrations WHERE version=31");
                if (!v31Applied.rowCount) {
                    await client.query("ALTER TABLE revisions ADD COLUMN IF NOT EXISTS excerpt TEXT NOT NULL DEFAULT ''");
                    await client.query("ALTER TABLE revisions ADD COLUMN IF NOT EXISTS snapshot TEXT NOT NULL DEFAULT '{}'");
                    await client.query("ALTER TABLE revisions ADD COLUMN IF NOT EXISTS is_working INTEGER NOT NULL DEFAULT 0");
                    await client.query("CREATE INDEX IF NOT EXISTS idx_revisions_working ON revisions(post_id, is_working, id DESC)");
                    await client.query("ALTER TABLE media ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'public'");
                    await client.query("ALTER TABLE media ADD COLUMN IF NOT EXISTS access_role TEXT NOT NULL DEFAULT 'subscriber'");
                    await client.query("ALTER TABLE model_content_types ADD COLUMN IF NOT EXISTS access TEXT NOT NULL DEFAULT '{}'");
                    await client.query("ALTER TABLE model_views ADD COLUMN IF NOT EXISTS access TEXT NOT NULL DEFAULT 'editor'");
                    await client.query("ALTER TABLE model_views ADD COLUMN IF NOT EXISTS published INTEGER NOT NULL DEFAULT 0");
                    await client.query(`
                        CREATE TABLE IF NOT EXISTS model_layouts (
                            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                            machine_name TEXT UNIQUE NOT NULL,
                            label TEXT NOT NULL,
                            description TEXT NOT NULL DEFAULT '',
                            regions TEXT NOT NULL DEFAULT '[]',
                            created_at TEXT NOT NULL,
                            updated_at TEXT NOT NULL
                        );
                    `);
                    await client.query("INSERT INTO schema_migrations (version) VALUES (31)");
                }
                for (const migration of [...DISCOVERY_MIGRATIONS, ...POST_PASSWORD_MIGRATIONS, ...IMAGE_MIGRATIONS, ...ASSEMBLY_MIGRATIONS, ...LEARNING_MIGRATIONS, ...SOCIAL_FEED_MIGRATIONS, ...CHATDESK_MIGRATIONS, ...MCP_MIGRATIONS, ...ACCESS_KEY_MIGRATIONS, ...AUDIT_MIGRATIONS, ...TWO_FACTOR_MIGRATIONS, ...PROFILE_FIELD_MIGRATIONS, ...HIGH_TRAFFIC_INDEXES, ...SMS_AND_V52_REMEDIATION]) {
                    const discovered = await client.query("SELECT version FROM schema_migrations WHERE version=$1", [migration.version]);
                    if (!discovered.rowCount) {
                        await client.query(migration.sql);
                        await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [migration.version]);
                    }
                }
                await client.query("COMMIT");
            }
            catch (error) {
                await client.query("ROLLBACK");
                throw error;
            }
            finally {
                client.release();
            }
        })().catch(error => { state.ryMigration = undefined; throw error; });
    }
    await state.ryMigration;
}
async function query(text: string, values: unknown[]) {
    await initialize();
    return (context.getStore() ?? pool()).query(text, values);
}
const database = {
    async one(text: string, ...values: unknown[]): Promise<any> { return (await query(text, values)).rows[0]; },
    async many(text: string, ...values: unknown[]): Promise<any[]> { return (await query(text, values)).rows; },
    async execute(text: string, ...values: unknown[]): Promise<{
        id: number;
        changes: number;
    }> {
        const result = await query(text, values);
        return { id: result.rows[0]?.id, changes: result.rowCount ?? 0 };
    },
};
export function getDb() { return database; }
export async function closeDb(): Promise<void> {
    if (state.ryPool) await state.ryPool.end();
    state.ryPool = undefined;
    state.ryMigration = undefined;
}
export function now(): string { return new Date().toISOString(); }
export async function withTransaction<T>(work: () => Promise<T>): Promise<T> {
    await initialize();
    if (context.getStore())
        return work();
    const client = await pool().connect();
    try {
        await client.query("BEGIN");
        const result = await context.run(client, work);
        await client.query("COMMIT");
        return result;
    }
    catch (error) {
        await client.query("ROLLBACK");
        throw error;
    }
    finally {
        client.release();
    }
}
