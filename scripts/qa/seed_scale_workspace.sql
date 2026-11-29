\set ON_ERROR_STOP on
\timing on
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('opengtm:scale-lab-100k'));
SELECT gen_random_uuid()::text AS ws, owner_id AS owner
FROM workspaces WHERE id = :'owner_workspace' AND owner_id IS NOT NULL \gset
-- The unique workspace slug prevents a retry from mixing with existing data.
INSERT INTO workspaces(id,name,slug,description,icon,owner_id,created_at,updated_at)
VALUES (:'ws','Scale Lab 100K','scale-lab-100k','Synthetic companies and contacts for local testing.',
        '🧪',:owner,extract(epoch from now()),extract(epoch from now()));
INSERT INTO workspace_members(workspace_id,user_id,role,created_at)
VALUES (:'ws',:owner,'owner',extract(epoch from now()));

SET LOCAL ROLE yupcha_runtime;
SELECT set_config('app.workspace_id', :'ws', true);
CREATE TEMP TABLE fixture (
    kind text, seq integer, employer integer, facts jsonb, role_facts jsonb, age_days integer,
    PRIMARY KEY(kind,seq)
) ON COMMIT DROP;
\copy fixture FROM STDIN WITH (FORMAT csv)
-- GENERATED CSV --
ANALYZE fixture;
-- All IDs belong to a newly created workspace. Load identity and accepted-field
-- projections together so searches, inspectors, edits and subsequent imports agree.
CREATE TEMP TABLE resolved ON COMMIT DROP AS
SELECT kind,seq,gen_random_uuid()::text AS id FROM fixture;
ALTER TABLE resolved ADD PRIMARY KEY(kind,seq);
ANALYZE resolved;
INSERT INTO company_entities(id,workspace_id,canonical_name,primary_domain,primary_city,identity_keys,
       fields,sources,source_agreement,corroboration_count,observation_count,accepted_fields,first_seen,last_seen)
SELECT r.id,:'ws',f.facts->>'name',f.facts->>'domain',f.facts->>'city','{}','{}','[]','{}',1,1,f.facts,
       now()-make_interval(days=>f.age_days),now()-make_interval(days=>f.age_days)
FROM resolved r JOIN fixture f USING(kind,seq) WHERE r.kind='company';
INSERT INTO company_identifiers(workspace_id,kind,value,entity_id)
SELECT :'ws',CASE WHEN f.facts?'domain' THEN 'domain' ELSE 'record_name' END,
       coalesce(f.facts->>'domain',encode(sha256(convert_to(lower(f.facts->>'name')||'|'||(f.facts->>'city'),'UTF8')),'hex')),r.id
FROM resolved r JOIN fixture f USING(kind,seq) WHERE r.kind='company';
INSERT INTO person_entities(id,workspace_id,full_name,company_entity_id,identity_keys,fields,
       corroboration_count,accepted_fields,first_seen,last_seen)
SELECT r.id,:'ws',f.facts->>'full_name',c.id,'{}','{}',1,f.facts,
       now()-make_interval(days=>f.age_days),now()-make_interval(days=>f.age_days)
FROM resolved r JOIN fixture f USING(kind,seq) JOIN resolved c ON c.kind='company' AND c.seq=f.employer
WHERE r.kind='person';
INSERT INTO person_identifiers(workspace_id,kind,value,person_id)
SELECT :'ws',CASE WHEN f.facts?'email' THEN 'email' ELSE 'legacy_id' END,
       coalesce(f.facts->>'email','import:scale-lab:'||f.seq),r.id
FROM resolved r JOIN fixture f USING(kind,seq) WHERE r.kind='person';
INSERT INTO record_external_identities(workspace_id,source,record_type,external_id,record_id)
SELECT :'ws','import:scale-lab',kind,seq::text,id FROM resolved;

-- Attach current roles in bulk. Record identities and dates come from this fixture only.
CREATE TEMP TABLE roles ON COMMIT DROP AS
SELECT p.id AS person_id, c.id AS company_id, cf.facts->>'name' AS company_name,
       cf.facts->>'domain' AS company_domain, f.role_facts,
       now() - make_interval(days => f.age_days) AS observed
FROM fixture f JOIN resolved p ON p.kind='person' AND p.seq=f.seq
JOIN resolved c ON c.kind='company' AND c.seq=f.employer
JOIN fixture cf ON cf.kind='company' AND cf.seq=f.employer
WHERE f.kind='person';
ANALYZE roles;
INSERT INTO person_employments(workspace_id,person_id,company_key,company_entity_id,company_name,
    company_domain,title,titles,source,first_observed_at,last_observed_at,is_current,accepted_fields)
SELECT :'ws',person_id,'record:'||company_id,company_id,company_name,company_domain,role_facts->>'title',
       '[]','import:scale-lab',observed,observed,1,role_facts FROM roles;
CREATE TEMP TABLE fixture_history ON COMMIT DROP AS
SELECT r.kind,r.id,k.key,k.value,now()-make_interval(days=>f.age_days) AS observed
FROM resolved r JOIN fixture f USING(kind,seq), LATERAL jsonb_each(f.facts) k
UNION ALL
SELECT 'employment'::text AS kind,e.id::text AS id,k.key,k.value,r.observed
FROM person_employments e JOIN roles r ON r.person_id=e.person_id,
     LATERAL jsonb_each(r.role_facts) k WHERE e.workspace_id=:'ws'
UNION ALL SELECT 'person',person_id,'current_employment',to_jsonb(company_id),observed FROM roles;
INSERT INTO record_field_owners(workspace_id,record_type,record_id,field_name,source,priority,updated_at)
SELECT :'ws',kind,id,key,'import:scale-lab',opengtm_record_priority('import:scale-lab'),observed FROM fixture_history;
INSERT INTO record_observations(workspace_id,record_type,record_id,field_name,value,source,observed_at,accepted,reason)
SELECT :'ws',kind,id,key,value,'import:scale-lab',observed,true,'' FROM fixture_history;

-- Draft workbooks reference the same records displayed in Companies and People.
CREATE TEMP TABLE books(id text, name text, kind text, size integer, start_seq integer) ON COMMIT DROP;
INSERT INTO books VALUES
(gen_random_uuid()::text,'Account research sample','company',500,0),
(gen_random_uuid()::text,'Contact review','person',1000,0),
(gen_random_uuid()::text,'Portfolio QA','company',2500,1000);
INSERT INTO workbooks(id,workspace_id,name,description,status,source_type,source_config,columns_config,
     total_rows,completed_rows,sync_to_leads,budget_spent_usd,record_type)
SELECT id,:'ws',name,'Local synthetic QA records','draft','records','{"row_storage_version":2}',
    (SELECT json_agg(json_build_object('id',field,'name',initcap(field),'type','lead_field','lead_field',field,'target_field',field))
     FROM unnest(CASE WHEN kind='company' THEN ARRAY['company','website','industry','city']
                      ELSE ARRAY['company','contact_person','email'] END) AS field),
    size,0,false,0,kind FROM books;
INSERT INTO workbook_rows(workbook_id,workspace_id,position,data,enrichments,corroboration_count,company_entity_id,person_entity_id)
SELECT b.id,:'ws',r.seq-b.start_seq-1,'{}','{}',1,coalesce(p.company_entity_id,r.id),
       CASE WHEN b.kind='person' THEN r.id END
FROM books b JOIN resolved r ON r.kind=b.kind AND r.seq BETWEEN b.start_seq+1 AND b.start_seq+b.size
LEFT JOIN person_entities p ON b.kind='person' AND p.id=r.id AND p.workspace_id=:'ws';
DO $$
DECLARE ws text := current_setting('app.workspace_id');
BEGIN
    IF (SELECT count(*) FROM company_entities WHERE workspace_id=ws) <> 20000
       OR (SELECT count(*) FROM person_entities WHERE workspace_id=ws) <> 80000
       OR (SELECT count(DISTINCT e.person_id) FROM person_employments e JOIN person_entities p
           ON p.id=e.person_id AND p.workspace_id=ws AND p.company_entity_id=e.company_entity_id
           WHERE e.workspace_id=ws AND e.is_current=1) <> 80000
       OR (SELECT count(*) FROM workbook_rows WHERE workspace_id=ws) <> 4000
    THEN RAISE EXCEPTION 'Scale fixture validation failed'; END IF;
END $$;
COMMIT;
\echo Loaded Scale Lab 100K into :ws
