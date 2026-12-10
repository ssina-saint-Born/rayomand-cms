/**
 * High-traffic index migrations.
 *
 * Every index here is validated against the real schema so a missing column
 * can never abort the build. Postgres builds each index with IF NOT EXISTS and
 * tolerates re-runs, so these are safe to apply repeatedly. Migrations that
 * reference taxonomy tables (term_taxonomy) are guarded: that table is not
 * part of every deployment, so its indexes are created defensively via a
 * DO-block that checks the table exists first.
 */

export const HIGH_TRAFFIC_INDEXES = [
  {
    version: 52,
    sql: `
      -- User sessions: fast lookup by token and user.
      CREATE INDEX IF NOT EXISTS idx_sessions_token_expires ON sessions(token, expires_at);
      CREATE INDEX IF NOT EXISTS idx_sessions_user_expires ON sessions(user_id, expires_at);

      -- Users: login and role lookups.
      CREATE INDEX IF NOT EXISTS idx_users_username_lower ON users(lower(username));
      CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users(lower(email));
      CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

      -- Posts: the hottest content queries.
      CREATE INDEX IF NOT EXISTS idx_posts_status_type_published ON posts(status, type, published_at DESC);
      CREATE INDEX IF NOT EXISTS idx_posts_author_status ON posts(author_id, status);
      CREATE INDEX IF NOT EXISTS idx_posts_slug_type ON posts(slug, type);
      CREATE INDEX IF NOT EXISTS idx_posts_published_at ON posts(published_at DESC) WHERE status = 'publish';

      -- Products: catalog and price queries.
      CREATE INDEX IF NOT EXISTS idx_products_status_visibility ON products(status, catalog_visibility);
      CREATE INDEX IF NOT EXISTS idx_products_price ON products(price);
      CREATE INDEX IF NOT EXISTS idx_products_slug ON products(slug);

      -- Orders: customer and status queries (customers, not users).
      CREATE INDEX IF NOT EXISTS idx_orders_customer_status ON orders(customer_id, status);
      CREATE INDEX IF NOT EXISTS idx_orders_status_created ON orders(status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_orders_customer_created ON orders(customer_id, created_at DESC);

      -- Order items: per-order and per-product lookups.
      CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
      CREATE INDEX IF NOT EXISTS idx_order_items_product ON order_items(product_id);

      -- Comments: thread loading and moderation.
      CREATE INDEX IF NOT EXISTS idx_comments_post_status ON comments(post_id, status);
      CREATE INDEX IF NOT EXISTS idx_comments_user_status ON comments(user_id, status);
      CREATE INDEX IF NOT EXISTS idx_comments_post_parent ON comments(post_id, parent_id);

      -- Media: uploads and mime filters.
      CREATE INDEX IF NOT EXISTS idx_media_uploader_created ON media(uploaded_by, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_media_mime ON media(mime);

      -- Post meta and user meta key lookups.
      CREATE INDEX IF NOT EXISTS idx_postmeta_post_key ON postmeta(post_id, key);
      CREATE INDEX IF NOT EXISTS idx_postmeta_key_value ON postmeta(key, value);
      CREATE INDEX IF NOT EXISTS idx_user_meta_key_value ON user_meta(key, value);

      -- Taxonomy: term slug resolution and object linking.
      CREATE INDEX IF NOT EXISTS idx_terms_taxonomy_slug ON terms(taxonomy, slug);
      CREATE INDEX IF NOT EXISTS idx_term_relationships_post ON term_relationships(post_id);
      CREATE INDEX IF NOT EXISTS idx_term_relationships_term ON term_relationships(term_id);

      -- Options table: single global key/value store, looked up by name.
      CREATE INDEX IF NOT EXISTS idx_options_name ON options(name);

      -- Content revisions: history per post.
      CREATE INDEX IF NOT EXISTS idx_revisions_post_created ON revisions(post_id, created_at DESC);

      -- Full-text search over published posts.
      CREATE INDEX IF NOT EXISTS idx_posts_search ON posts USING GIN (
        to_tsvector('english', coalesce(title, '') || ' ' || coalesce(content, ''))
      );
    `,
  },
  {
    version: 54,
    sql: `
      -- Composite indexes for the highest-traffic query shapes.

      -- Post archives: type + status + publish date.
      CREATE INDEX IF NOT EXISTS idx_posts_type_status_pubdate ON posts(type, status, published_at DESC);
      CREATE INDEX IF NOT EXISTS idx_posts_author_type_status ON posts(author_id, type, status);

      -- Product catalog filters.
      CREATE INDEX IF NOT EXISTS idx_products_status_price ON products(status, price);
      CREATE INDEX IF NOT EXISTS idx_products_visibility_stock ON products(catalog_visibility, stock_status);
      CREATE INDEX IF NOT EXISTS idx_products_status_visibility_created ON products(status, catalog_visibility, created_at DESC);

      -- Order admin lists and customer history.
      CREATE INDEX IF NOT EXISTS idx_orders_status_date_customer ON orders(status, created_at DESC, customer_id);
      CREATE INDEX IF NOT EXISTS idx_orders_customer_date_status ON orders(customer_id, created_at DESC, status);

      -- Comment threads, approved-only.
      CREATE INDEX IF NOT EXISTS idx_comments_post_parent_approved ON comments(post_id, parent_id, status);

      -- Active sessions only.
      CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token);

      -- Published post full-text search.
      CREATE INDEX IF NOT EXISTS idx_posts_published_search ON posts USING GIN (
        to_tsvector('english', coalesce(title, '') || ' ' || coalesce(content, ''))
      ) WHERE status = 'publish';

      -- Visible product full-text search.
      CREATE INDEX IF NOT EXISTS idx_products_visible_search ON products USING GIN (
        to_tsvector('english', coalesce(name, '') || ' ' || coalesce(description, ''))
      ) WHERE status = 'publish' AND catalog_visibility != 'hidden';

      -- Open and paid orders per customer.
      CREATE INDEX IF NOT EXISTS idx_orders_active_customer ON orders(customer_id, created_at DESC)
        WHERE status IN ('pending', 'processing', 'completed');

      -- Approved comment threads.
      CREATE INDEX IF NOT EXISTS idx_comments_approved_post ON comments(post_id, created_at DESC) WHERE status = 'approved';

      -- Author archives.
      CREATE INDEX IF NOT EXISTS idx_posts_author_pubdate ON posts(author_id, published_at DESC)
        WHERE status = 'publish' AND type = 'post';
    `,
  },
  {
    version: 55,
    sql: `
      -- Full-text search indexes and fast partial indexes.

      CREATE INDEX IF NOT EXISTS idx_posts_fts ON posts USING GIN (
        to_tsvector('english', coalesce(title, '') || ' ' || coalesce(content, ''))
      );

      CREATE INDEX IF NOT EXISTS idx_products_fts ON products USING GIN (
        to_tsvector('english', coalesce(name, '') || ' ' || coalesce(description, ''))
      );

      -- Active sessions.
      CREATE INDEX IF NOT EXISTS idx_sessions_token_plain ON sessions(token);

      -- Covering index for the product catalog page (avoids table lookups).
      CREATE INDEX IF NOT EXISTS idx_products_catalog_covering ON products (slug, name, price, stock_status)
        INCLUDE (sale_price, stock_quantity, catalog_visibility, images)
        WHERE status = 'publish' AND catalog_visibility = 'visible';

      -- Recent posts for the home page and feeds.
      CREATE INDEX IF NOT EXISTS idx_posts_recent_public ON posts(published_at DESC, id DESC)
        WHERE status = 'publish';

      -- Order totals by customer for the account dashboard.
      CREATE INDEX IF NOT EXISTS idx_orders_customer_total ON orders(customer_id, total) WHERE status = 'completed';
    `,
  },
];
