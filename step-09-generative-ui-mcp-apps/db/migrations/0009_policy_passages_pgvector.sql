-- 0009: SEARCH BY MEANING (step 8, book lessons 19.13 to 19.16 and field guide F4).
--
-- Adds pgvector, the company's policy documents split into one passage per rule,
-- and a description (plus its embedding) on every product. Everything lives in
-- the same database as the business data, under the same FORCED row-level
-- security, so search by meaning gives no new way to see another company's rows.
-- This file runs on EVERY tenant database (npm run db:migrate:all): the shared
-- one and each dedicated one, so a tool never needs to know which tier it is on.

-- The vector type and the distance operators (<=> is cosine distance).
CREATE EXTENSION IF NOT EXISTS vector;

-- One row per document a company has loaded. document_id is the file name
-- people see in a citation, such as 'discounts.md'; it is unique per company.
CREATE TABLE policy_documents (
  org_id      text        NOT NULL,
  document_id text        NOT NULL CHECK (btrim(document_id) <> ''),
  title       text        NOT NULL CHECK (btrim(title) <> ''),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  -- Who loaded it last (a user ID from the verified token, or 'embed-script'), for the audit trail.
  updated_by  text        NOT NULL,
  PRIMARY KEY (org_id, document_id)
);

-- One row per RULE. (document_id, line) is the citation. The company is in the
-- key and in the foreign key, so a passage can't point at another company's document.
CREATE TABLE policy_passages (
  org_id          text         NOT NULL,
  document_id     text         NOT NULL,
  line            integer      NOT NULL CHECK (line >= 1),
  content         text         NOT NULL CHECK (btrim(content) <> ''),
  -- bge-m3 returns exactly 1024 numbers. The column type makes Postgres refuse
  -- any other length instead of storing a vector nobody can compare.
  embedding       vector(1024) NOT NULL,
  -- Which model made the vector. Vectors from different models can't be
  -- compared, so search reads only rows made by the model it asks with.
  embedding_model text         NOT NULL CHECK (btrim(embedding_model) <> ''),
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- Products by meaning. Nullable: a product added later has no description until
-- someone writes one, and find_products skips products without an embedding.
ALTER TABLE products ADD COLUMN description text CHECK (description IS NULL OR btrim(description) <> '');
ALTER TABLE products ADD COLUMN description_embedding vector(1024);
ALTER TABLE products ADD COLUMN description_embedding_model text;
ALTER TABLE products ADD CONSTRAINT products_embedding_has_model
  CHECK ((description_embedding IS NULL) = (description_embedding_model IS NULL));

-- Row-level security, exactly as in 0006: the company comes from
-- app.tenant_id, set per transaction, and a query with no company sees nothing.
ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_documents
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_passages
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The Worker's role reads policies and, for add_policy_document, replaces a
-- document: insert the new rows and delete the old ones, nothing else. It never
-- writes products (the embed script, run by the owner, does). Products are
-- already readable (0005), and that grant covers the new columns.
GRANT SELECT, INSERT, DELETE ON policy_documents, policy_passages TO stockroom_connector;

-- TRUNCATE ignores row-level security, so neither role gets it (as in 0005).
REVOKE TRUNCATE ON policy_documents, policy_passages FROM PUBLIC, stockroom_connector, CURRENT_USER;

-- One plain sentence per sample product, written for a person asking in their
-- own words ("something for a cold morning"), not for a keyword match. They go
-- to every company that already has these products. The owner would normally
-- skip no rows, but FORCE applies the policy to the owner too, so it is turned
-- off for this one statement and back on straight away (same transaction).
ALTER TABLE products NO FORCE ROW LEVEL SECURITY;
UPDATE products AS p
SET description = d.description
FROM (VALUES
  ('Danedar Black Tea 950g',      'Strong granulated black tea in a large family pack, for brewing a hot milk tea every morning.'),
  ('Green Tea 30 bags',           'Light green tea in individual bags, a calm caffeine-light drink after meals or in the evening.'),
  ('Kashmiri Chai Mix 400g',      'Pink salty tea mix with a creamy taste, made for cold winter days and wedding-style tea.'),
  ('Basmati Rice 5kg',            'Long-grain aromatic rice for biryani, pulao and special dinners.'),
  ('Sella Rice 5kg',              'Parboiled long-grain rice that stays firm, good for large pots and catering.'),
  ('Sunflower Oil 5L',            'Light neutral cooking oil for daily frying and everyday home cooking.'),
  ('Canola Oil 5L',               'Low-saturated-fat cooking oil for health-conscious kitchens, good for frying and baking.'),
  ('Banaspati Ghee 2.5kg',        'Rich vegetable ghee for deep frying, sweets and traditional dishes.'),
  ('Red Chilli Powder 200g',      'Hot ground red chillies that give curries colour and heat.'),
  ('Turmeric Powder 200g',        'Golden ground turmeric for colour and mild earthy flavour in curries and lentils.'),
  ('Biryani Masala 50g',          'Ready spice blend for biryani, a quick way to get the restaurant flavour at home.'),
  ('Garam Masala 100g',           'Warm ground spice blend to finish curries, meat dishes and lentils.'),
  ('Honey 500g',                  'Pure natural honey, a sweetener for tea and a soothing spoonful for a sore throat.'),
  ('White Sugar 1kg',             'Refined white sugar for tea, desserts and everyday baking.'),
  ('Chickpeas 1kg',               'Dried whole chickpeas for chana curry, chaat and salads; soak overnight before cooking.'),
  ('Red Lentils 1kg',             'Quick-cooking split red lentils for daal and soups, ready without soaking.'),
  ('Wheat Flour 10kg',            'Whole wheat flour in a big bag for daily rotis, parathas and bread.'),
  ('Mango Juice 1L',              'Sweet ready-to-drink mango juice, a cold fruit drink for guests and summer afternoons.'),
  ('Mineral Water 1.5L (6 pack)', 'Bottled drinking water in a six-pack, for offices, travel and events.'),
  ('Dishwash Liquid 500ml',       'Liquid soap that cuts grease on plates, pots and cutlery.'),
  ('Laundry Powder 1kg',          'Washing powder for removing stains from everyday clothes, by hand or in a machine.'),
  ('Floor Cleaner 1L',            'Scented floor cleaner for mopping tiles and marble and killing germs.'),
  ('Herbal Shampoo 400ml',        'Gentle herbal hair shampoo for daily washing and a clean scalp.'),
  ('Bath Soap (4 pack)',          'Four bars of bathing soap in one pack, for the whole family.'),
  ('Toothpaste 150g',             'Fluoride toothpaste for daily brushing and fresh breath.'),
  ('Salted Biscuits (12 pack)',   'Crisp salted biscuits in single-serve packs, a light snack with tea or for lunchboxes.'),
  ('Nimko Mix 400g',              'Crunchy spicy snack mix of fried lentils and gram, served with tea and at gatherings.')
) AS d (name, description)
WHERE p.name = d.name;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
