--
-- PostgreSQL database dump
--

-- Dumped from database version 18.6 (Debian 18.6-1.pgdg13+2)
-- Dumped by pg_dump version 18.6 (Debian 18.6-1.pgdg13+2)

--
-- Name: pg_trgm; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

--
-- Name: EXTENSION pg_trgm; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pg_trgm IS 'text similarity measurement and index searching based on trigrams';

--
-- Name: leads_search_tsv_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.leads_search_tsv_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
        BEGIN
            NEW.search_tsv := to_tsvector('english', coalesce(NEW.company, '') || ' ' || coalesce(NEW.city, '') || ' ' || coalesce(NEW.specialization, '') || ' ' || coalesce(NEW.notes, '') || ' ' || coalesce(NEW.description, ''));
            RETURN NEW;
        END
        $$;

--
-- Name: opengtm_record_accept(text, text, text, jsonb, text, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_accept(ws text, kind text, rid text, changes jsonb, src text, replace_values boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql
    AS $_$
DECLARE current_values jsonb; result jsonb; entry record; owner_priority integer; priority integer;
 parent_person text; can_accept boolean; v jsonb; changed boolean:=false; owner_time timestamptz; obs timestamptz:=coalesce(nullif(current_setting('opengtm.record_observed_at',true),'')::timestamptz,now());
BEGIN
 PERFORM opengtm_record_workspace(ws);
 IF jsonb_typeof(changes) IS DISTINCT FROM 'object' OR octet_length(changes::text)>262144 THEN
  RAISE EXCEPTION 'record fields must be an object up to 256 KiB' USING ERRCODE='22023';
 END IF;
 IF kind='company' THEN
  SELECT accepted_fields INTO current_values FROM company_entities WHERE id=rid AND workspace_id=ws FOR UPDATE;
 ELSIF kind='person' THEN
  SELECT accepted_fields INTO current_values FROM person_entities WHERE id=rid AND workspace_id=ws FOR UPDATE;
 ELSIF kind='employment' THEN
  SELECT person_id INTO parent_person FROM person_employments WHERE id::text=rid AND workspace_id=ws;
  PERFORM 1 FROM person_entities WHERE id=parent_person AND workspace_id=ws FOR UPDATE;
  SELECT accepted_fields INTO current_values FROM person_employments WHERE id::text=rid AND workspace_id=ws FOR UPDATE;
 ELSE RAISE EXCEPTION 'unsupported record type' USING ERRCODE='22023'; END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'record not found' USING ERRCODE='P0002'; END IF;
 result:=coalesce(current_values,'{}');
 priority:=opengtm_record_priority(src);
 FOR entry IN SELECT * FROM jsonb_each(changes) LOOP
  IF entry.key IN ('id','workspace_id','record_type','company_id','person_id','employment_id','record_version','__proto__','constructor','prototype') OR left(entry.key,1)='_' OR length(entry.key)>128 THEN
   RAISE EXCEPTION 'reserved or oversized record field' USING ERRCODE='22023';
  END IF;
  v:=entry.value;
  IF entry.key IN ('score','employee_count_exact') AND v='""'::jsonb THEN v:='null'::jsonb; END IF;
  IF entry.key='employee_count_exact' AND v<>'null'::jsonb THEN
   IF (v#>>'{}') !~ '^[0-9]{1,10}$' THEN RAISE EXCEPTION 'employee_count_exact must be a nonnegative integer' USING ERRCODE='22023'; END IF;
   IF (v#>>'{}')::numeric>1000000000 THEN RAISE EXCEPTION 'employee_count_exact is too large' USING ERRCODE='22023'; END IF;
  END IF;
  IF entry.key='score' AND v<>'null'::jsonb AND (v#>>'{}') !~ '^([0-9]|[1-9][0-9]|100)$' THEN
   RAISE EXCEPTION 'score must be between 0 and 100' USING ERRCODE='22023';
  END IF;
  SELECT f.priority,f.updated_at INTO owner_priority,owner_time FROM record_field_owners f WHERE f.workspace_id=ws AND f.record_type=kind AND f.record_id=rid AND f.field_name=entry.key;
  can_accept:=replace_values OR NOT(result ? entry.key) OR result->entry.key IN ('null'::jsonb,'""'::jsonb,'"N/A"'::jsonb) OR (priority>=coalesce(owner_priority,0) AND obs>=coalesce(owner_time,obs));
  IF NOT replace_values AND v IN ('null'::jsonb,'""'::jsonb) THEN can_accept:=false; END IF;
  IF result->entry.key IS NOT DISTINCT FROM v THEN
   IF can_accept AND (owner_priority IS NULL OR priority>=owner_priority) THEN
    INSERT INTO record_field_owners(workspace_id,record_type,record_id,field_name,source,priority,updated_at) VALUES(ws,kind,rid,entry.key,src,priority,obs)
    ON CONFLICT(workspace_id,record_type,record_id,field_name) DO UPDATE SET source=excluded.source,priority=excluded.priority,updated_at=excluded.updated_at;
   END IF;
   CONTINUE;
  END IF;
  INSERT INTO record_observations(workspace_id,record_type,record_id,field_name,value,source,observed_at,accepted,reason)
   VALUES(ws,kind,rid,entry.key,v,src,obs,can_accept,CASE WHEN can_accept THEN '' ELSE 'accepted_value_protected' END);
  IF can_accept THEN
   result:=jsonb_set(result,ARRAY[entry.key],v,true); changed:=true;
   INSERT INTO record_field_owners(workspace_id,record_type,record_id,field_name,source,priority,updated_at)
    VALUES(ws,kind,rid,entry.key,src,priority,obs)
    ON CONFLICT(workspace_id,record_type,record_id,field_name) DO UPDATE SET source=excluded.source,priority=excluded.priority,updated_at=excluded.updated_at;
  END IF;
 END LOOP;
 IF changed THEN
  IF kind='company' THEN
   UPDATE company_entities SET accepted_fields=result,record_version=record_version+1,last_seen=now() AT TIME ZONE 'UTC'
    WHERE id=rid AND workspace_id=ws;
  ELSIF kind='person' THEN
   UPDATE person_entities SET accepted_fields=result,record_version=record_version+1,last_seen=now() AT TIME ZONE 'UTC' WHERE id=rid AND workspace_id=ws;
  ELSE
   UPDATE person_employments SET accepted_fields=result WHERE id::text=rid AND workspace_id=ws;
   UPDATE person_entities SET record_version=record_version+1 WHERE workspace_id=ws AND id=parent_person;
  END IF;
 END IF;
 RETURN result;
END $_$;

--
-- Name: opengtm_record_cell_write(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_cell_write() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE r record;col jsonb;field text;typ text;target_id text;
BEGIN
 IF NEW.status<>'complete' OR NEW.value IS NULL THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT 1 FROM workbook_enrichments WHERE workspace_id=NEW.workspace_id AND workbook_id=NEW.workbook_id AND lead_id=NEW.lead_id AND column_id=NEW.column_id AND status='complete' AND value IS NOT DISTINCT FROM NEW.value) THEN RETURN NEW; END IF;
 PERFORM opengtm_record_workspace(NEW.workspace_id);
 SELECT elem INTO col FROM workbooks w,jsonb_array_elements(w.columns_config::jsonb) elem WHERE w.id=NEW.workbook_id AND w.workspace_id=NEW.workspace_id AND elem->>'id'=NEW.column_id LIMIT 1;
 field:=col->>'target_field';
 IF field IS NULL OR field='' OR coalesce(col->>'type','') NOT IN ('enrichment','waterfall','ai_formula','research','http','agent') THEN RETURN NEW; END IF;
 SELECT * INTO r FROM record_workbook_rows WHERE workbook_id=NEW.workbook_id AND workspace_id=NEW.workspace_id AND coalesce(lead_id,id)=NEW.lead_id ORDER BY id LIMIT 1;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF field IN ('company','website','domain','description','city','state','country','address','industry','industry_tags','specialization','company_size','employee_count_exact','company_size_basis','revenue_range','founded_year','founding_year','technologies','funding_stage','funding_amount','funding_date','hiring_signals','company_linkedin_url','company_email','company_phone') OR r.person_entity_id IS NULL THEN
  typ:='company';target_id:=r.company_entity_id;field:=CASE field WHEN 'company' THEN 'name' WHEN 'company_linkedin_url' THEN 'linkedin_url' WHEN 'company_email' THEN 'email' WHEN 'company_phone' THEN 'phone' ELSE field END;
 ELSIF field IN ('contact_title','title','department','seniority') AND r.employment_id IS NOT NULL THEN typ:='employment';target_id:=r.employment_id::text;field:=CASE WHEN field='contact_title' THEN 'title' ELSE field END;
 ELSE typ:='person';target_id:=r.person_entity_id;field:=CASE WHEN field='contact_person' THEN 'full_name' ELSE field END; END IF;
 IF target_id IS NOT NULL THEN PERFORM opengtm_record_accept(NEW.workspace_id,typ,target_id,jsonb_build_object(field,NEW.value),'provider:'||coalesce(NEW.provider,'unknown'),false); END IF;RETURN NEW;
END $$;

--
-- Name: opengtm_record_domain(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_domain(value text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
 SELECT lower(split_part(split_part(split_part(regexp_replace(regexp_replace(trim(coalesce(value,'')),'^https?://','','i'),'^www\.','','i'),'/',1),'?',1),'#',1))
$$;

--
-- Name: opengtm_record_flat(text, text, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_flat(ws text, cid text, pid text, eid integer DEFAULT NULL::integer) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE result jsonb:='{}';c company_entities%ROWTYPE;p person_entities%ROWTYPE;e person_employments%ROWTYPE;
BEGIN
 IF ws IS DISTINCT FROM current_setting('app.workspace_id',true) THEN RETURN '{}'; END IF;
 IF pid IS NOT NULL THEN SELECT * INTO p FROM person_entities WHERE workspace_id=ws AND id=pid; IF FOUND THEN cid:=p.company_entity_id; END IF; END IF;
 IF cid IS NOT NULL THEN
  SELECT * INTO c FROM company_entities WHERE workspace_id=ws AND id=cid;
  IF FOUND THEN result:=(c.accepted_fields-'name'-'domain')||jsonb_build_object('company',coalesce(c.accepted_fields->>'name',c.canonical_name),'company_id',c.id,'company_entity_id',c.id,'account_id',c.id,'record_type','company','company_name',coalesce(c.accepted_fields->>'name',c.canonical_name),'domain',coalesce(c.accepted_fields->>'domain',c.primary_domain),'company_domain',coalesce(c.accepted_fields->>'domain',c.primary_domain),'website',coalesce(c.accepted_fields->>'website',CASE WHEN c.primary_domain IS NOT NULL THEN 'https://'||c.primary_domain ELSE '' END)); END IF;
 END IF;
 IF pid IS NOT NULL AND p.id IS NOT NULL THEN
  IF cid IS NULL THEN result:=jsonb_build_object('company','','company_name','','company_domain','','domain','','website','','company_id',NULL,'company_entity_id',NULL,'city',NULL,'state',NULL,'address',NULL,'description',NULL,'industry',NULL,'specialization',NULL,'company_size',NULL,'employee_count_exact',NULL,'technologies',NULL,'funding_stage',NULL,'revenue_range',NULL); END IF;
  result:=result-'email'-'phone'-'linkedin_url'-'score'-'score_tier';
  result:=result||p.accepted_fields||jsonb_build_object('employment_id',NULL,'contact_title',NULL,'record_type','person','person_id',p.id,'canonical_person_id',p.id,'person_entity_id',p.id,'contact_person',coalesce(p.accepted_fields->>'full_name',p.full_name));
  SELECT * INTO e FROM person_employments WHERE workspace_id=ws AND person_id=pid AND is_current<>0 ORDER BY last_observed_at DESC,id DESC LIMIT 1;
  IF FOUND THEN result:=result||(e.accepted_fields-'title')||jsonb_build_object('contact_title',coalesce(e.accepted_fields->>'title',e.title),'employment_id',e.id); END IF;
 END IF;
 RETURN result;
END $$;

--
-- Name: opengtm_record_graph_observation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_graph_observation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE item record;v jsonb;field text;src text;BEGIN
 IF current_setting('opengtm.record_restoring',true)='true' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.accepted_fields IS DISTINCT FROM OLD.accepted_fields OR NEW.fields::jsonb IS NOT DISTINCT FROM OLD.fields::jsonb THEN RETURN NEW; END IF;
 END IF;
 PERFORM opengtm_record_workspace(NEW.workspace_id);
 IF NOT(NEW.accepted_fields?'name') THEN PERFORM opengtm_record_accept(NEW.workspace_id,'company',NEW.id,jsonb_strip_nulls(jsonb_build_object('name',NEW.canonical_name,'domain',NEW.primary_domain,'city',NEW.primary_city)),'provider:entity_graph',false);END IF;
 FOR item IN SELECT * FROM jsonb_each(coalesce(NEW.fields::jsonb,'{}')) LOOP
  IF item.key NOT IN ('company','website','city','state','country','address','description','industry','company_size','employee_count_exact','specialization','technologies','funding_stage','revenue_range') OR jsonb_typeof(item.value)<>'array' OR jsonb_array_length(item.value)=0 THEN CONTINUE; END IF;
  v:=item.value->-1;field:=CASE WHEN item.key='company' THEN 'name' ELSE item.key END;src:='provider:'||coalesce(v->>'source','entity_graph');
  IF v?'value' THEN PERFORM opengtm_record_accept(NEW.workspace_id,'company',NEW.id,jsonb_build_object(field,v->'value'),src,false); END IF;
 END LOOP;
 RETURN NEW;
END $$;

--
-- Name: opengtm_record_identity_delete(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_identity_delete() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE kind text:=CASE WHEN TG_TABLE_NAME='company_entities' THEN 'company' ELSE 'person' END;
BEGIN
 DELETE FROM record_external_identities WHERE workspace_id=OLD.workspace_id AND record_type=kind AND record_id=OLD.id;
 DELETE FROM record_field_owners WHERE workspace_id=OLD.workspace_id AND record_type=kind AND record_id=OLD.id;
 RETURN OLD;
END $$;

--
-- Name: opengtm_record_ingest_flat(text, text, jsonb, text, text, text, text, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_ingest_flat(ws text, subject text, data jsonb, source text, external_key text DEFAULT ''::text, company_ref text DEFAULT NULL::text, person_ref text DEFAULT NULL::text, replace_values boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE cd jsonb:='{}';pd jsonb:='{}';ed jsonb:='{}';entry record;
 personal text[]:=ARRAY['first_name','last_name','email','phone','linkedin_url','contact_person','full_name','personal_email','mobile_phone','email_confidence','email_provider','phone_provider','email_verify','email_verify_status'];
 corporate text[]:=ARRAY['website','domain','description','city','state','country','address','industry','industry_tags','specialization','company_size','employee_count_exact','company_size_basis','revenue_range','founded_year','founding_year','technologies','funding_stage','funding_amount','funding_date','hiring_signals','glassdoor_rating'];
BEGIN
 PERFORM opengtm_record_workspace(ws);
 IF jsonb_typeof(data) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'row must be an object' USING ERRCODE='22023'; END IF;
 IF subject IS NULL OR subject='' THEN subject:=CASE WHEN person_ref IS NOT NULL OR nullif(data->>'contact_person','') IS NOT NULL OR nullif(data->>'full_name','') IS NOT NULL OR nullif(data->>'first_name','') IS NOT NULL OR (data->>'linkedin_url') ~ 'linkedin\.com/in/' OR (nullif(data->>'email','') IS NOT NULL AND nullif(data->>'company','') IS NULL AND nullif(data->>'website','') IS NULL) THEN 'person' ELSE 'company' END; END IF;
 FOR entry IN SELECT * FROM jsonb_each(data) LOOP
  IF entry.key IN ('id','row_id','lead_id','workspace_id','company_id','person_id','company_entity_id','person_entity_id','employment_id','canonical_entity_id','canonical_person_id','account_id','corroboration_count','created_at','updated_at','last_enriched_at','source','source_url','collection_job_id','record_type','enrichment_attempts','enrichment_waterfall','field_provenance') OR left(entry.key,1)='_' THEN CONTINUE; END IF;
  IF entry.key='company' THEN cd:=cd||jsonb_build_object('name',entry.value);
  ELSIF subject='person' AND entry.key='linkedin_url' AND coalesce(entry.value#>>'{}','') !~ 'linkedin\.com/in/' THEN cd:=cd||jsonb_build_object('linkedin_url',entry.value);
  ELSIF entry.key='company_linkedin_url' THEN cd:=cd||jsonb_build_object('linkedin_url',entry.value);
  ELSIF entry.key='company_email' THEN cd:=cd||jsonb_build_object('email',entry.value);
  ELSIF entry.key='company_phone' THEN cd:=cd||jsonb_build_object('phone',entry.value);
  ELSIF subject='person' AND entry.key='email' AND (source LIKE 'provider:collect:%' OR source IN ('import:legacy-leads','provider:legacy'))
    AND lower(split_part(coalesce(entry.value#>>'{}',''),'@',1)) IN ('info','sales','contact','hello','hr','support','admin','careers','team','office','jobs','enquiries','enquiry')
    THEN cd:=cd||jsonb_build_object('email',entry.value);
  ELSIF subject='person' AND entry.key=ANY(ARRAY['contact_title','title','department','seniority']) THEN ed:=ed||jsonb_build_object(CASE WHEN entry.key='contact_title' THEN 'title' ELSE entry.key END,entry.value);
  ELSIF subject='person' AND entry.key=ANY(personal) THEN pd:=pd||jsonb_build_object(CASE WHEN entry.key='contact_person' THEN 'full_name' ELSE entry.key END,entry.value);
  ELSIF subject='company' OR entry.key=ANY(corporate) THEN cd:=cd||jsonb_build_object(entry.key,entry.value);
  ELSE pd:=pd||jsonb_build_object(entry.key,entry.value); END IF;
 END LOOP;
 RETURN opengtm_record_upsert(ws,subject,jsonb_build_object('company',cd,'person',pd,'employment',ed,'company_id',company_ref,'person_id',person_ref),source,external_key,replace_values);
END $$;

--
-- Name: opengtm_record_lead_link(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_lead_link() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
 INSERT INTO legacy_record_links(workspace_id,lead_id,company_id,person_id,employment_id) VALUES(NEW.workspace_id,NEW.id,NEW.company_entity_id,NEW.person_entity_id,NEW.employment_id)
 ON CONFLICT(workspace_id,lead_id) DO UPDATE SET company_id=excluded.company_id,person_id=excluded.person_id,employment_id=excluded.employment_id;RETURN NEW;
END $$;

--
-- Name: opengtm_record_lead_write(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_lead_write() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE links jsonb;changes jsonb;src text;subject text;
BEGIN
 PERFORM opengtm_record_workspace(NEW.workspace_id);IF current_setting('opengtm.record_repointing',true)='true' THEN RETURN NEW; END IF;changes:=to_jsonb(NEW);
 -- Historical Lead observations may predate canonical validation. Preserve the
 -- observation without admitting an invalid value into accepted record facts.
 IF NEW.score IS NULL OR NEW.score<0 OR NEW.score>100 THEN changes:=changes-'score';END IF;
 IF NEW.employee_count_exact IS NULL OR NEW.employee_count_exact<0 OR NEW.employee_count_exact>1000000000 THEN changes:=changes-'employee_count_exact';END IF;
 IF TG_OP='INSERT' THEN
  IF coalesce(NEW.score,0)=0 THEN changes:=changes-'score';IF coalesce(NEW.score_tier,'unqualified')='unqualified' THEN changes:=changes-'score_tier'; END IF;END IF;
  IF coalesce(NEW.employee_count_exact,0)=0 THEN changes:=changes-'employee_count_exact';END IF;
 END IF;
 IF TG_OP='UPDATE' AND (NEW.company_entity_id IS NOT NULL OR NEW.person_entity_id IS NOT NULL) THEN
  SELECT coalesce(jsonb_object_agg(n.key,n.value),'{}') INTO changes FROM jsonb_each(changes) n WHERE n.value IS DISTINCT FROM to_jsonb(OLD)->n.key;
  IF NEW.person_entity_id IS NOT NULL THEN SELECT company_entity_id INTO NEW.company_entity_id FROM person_entities WHERE workspace_id=NEW.workspace_id AND id=NEW.person_entity_id; END IF;
 END IF;
 subject:=CASE WHEN NEW.person_entity_id IS NOT NULL OR nullif(NEW.contact_person,'') IS NOT NULL OR coalesce(NEW.linkedin_url,'') ~ 'linkedin\.com/in/' THEN 'person' ELSE 'company' END;
 src:=coalesce(nullif(current_setting('opengtm.record_source',true),''),CASE WHEN TG_OP='INSERT' THEN 'import:legacy-leads' ELSE 'provider:legacy' END);
 links:=opengtm_record_ingest_flat(NEW.workspace_id,subject,changes,src,'lead:'||NEW.id,NEW.company_entity_id,NEW.person_entity_id,src='manual' OR src LIKE 'connector:crm-wins:%');
 NEW.company_entity_id:=links->>'company_id';NEW.person_entity_id:=links->>'person_id';NEW.employment_id:=(links->>'employment_id')::integer;RETURN NEW;
END $$;

--
-- Name: opengtm_record_merge_company(text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_merge_company(ws text, kept text, merged text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $_$
DECLARE undo jsonb:='{}';rows jsonb;missing jsonb;t text;current_fields jsonb;old_source text;old_repoint text;v bigint;aud record;new_filters jsonb;aud_undo jsonb:='[]';BEGIN
 PERFORM opengtm_record_workspace(ws);
 IF kept=merged OR NOT EXISTS(SELECT 1 FROM company_entities WHERE workspace_id=ws AND id=kept) OR NOT EXISTS(SELECT 1 FROM company_entities WHERE workspace_id=ws AND id=merged) THEN RAISE EXCEPTION 'company not found' USING ERRCODE='P0002'; END IF;
 SELECT accepted_fields INTO current_fields FROM company_entities WHERE workspace_id=ws AND id=kept FOR UPDATE;
 undo:=jsonb_build_object('kept',kept,'merged',merged,'kept_fields',current_fields,'merged_fields',(SELECT accepted_fields FROM company_entities WHERE workspace_id=ws AND id=merged),'merged_version',(SELECT record_version FROM company_entities WHERE workspace_id=ws AND id=merged));
 SELECT coalesce(jsonb_agg(to_jsonb(o)),'[]') INTO rows FROM record_field_owners o WHERE workspace_id=ws AND record_type='company' AND record_id IN (kept,merged);undo:=undo||jsonb_build_object('owners',rows);
 SELECT coalesce(jsonb_agg(id),'[]') INTO rows FROM record_observations WHERE workspace_id=ws AND record_type='company' AND record_id=merged;undo:=undo||jsonb_build_object('observations',rows);
 SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') INTO rows FROM record_external_identities x WHERE workspace_id=ws AND record_type='company' AND record_id=merged;undo:=undo||jsonb_build_object('external_ids',rows);
 FOREACH t IN ARRAY ARRAY['leads','person_entities','person_employments','workbook_rows','audience_members','audience_membership_events','watch_subscriptions','signals','outreach_enrollments','outreach_sends','destination_deliveries','destination_inbound_receipts','playbook_results'] LOOP
  EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(r)),''[]'') FROM %I r WHERE workspace_id=$1 AND company_entity_id=$2',t) INTO rows USING ws,merged;
  undo:=undo||jsonb_build_object(t,rows);
 END LOOP;
 SELECT coalesce(jsonb_object_agg(key,value),'{}') INTO missing FROM company_entities,jsonb_each(accepted_fields) WHERE workspace_id=ws AND id=merged AND (NOT(current_fields?key) OR current_fields->key IN ('null'::jsonb,'""'::jsonb));
 PERFORM opengtm_record_accept(ws,'company',kept,missing,'manual',true);
 SELECT accepted_fields INTO current_fields FROM company_entities WHERE workspace_id=ws AND id=kept;
 PERFORM opengtm_record_accept(ws,'company',kept,current_fields,'manual',true);
 old_source:=current_setting('opengtm.record_source',true);old_repoint:=current_setting('opengtm.record_repointing',true);
 PERFORM set_config('opengtm.record_repointing','true',true);
 UPDATE company_identifiers SET entity_id=kept WHERE workspace_id=ws AND entity_id=merged;
 UPDATE record_external_identities SET record_id=kept WHERE workspace_id=ws AND record_type='company' AND record_id=merged;
 UPDATE record_observations SET record_id=kept WHERE workspace_id=ws AND record_type='company' AND record_id=merged;
 DELETE FROM record_field_owners WHERE workspace_id=ws AND record_type='company' AND record_id=merged;
 FOR aud IN SELECT id,filters::jsonb AS filters FROM audiences WHERE workspace_id=ws AND filters::jsonb->>'_record_type'='company' AND (filters::jsonb->'record_ids') ? merged LOOP
  SELECT jsonb_set(aud.filters,'{record_ids}',coalesce(jsonb_agg(DISTINCT to_jsonb(CASE WHEN value=merged THEN kept ELSE value END)),'[]')) INTO new_filters FROM jsonb_array_elements_text(aud.filters->'record_ids');
  aud_undo:=aud_undo||jsonb_build_array(jsonb_build_object('id',aud.id,'before',aud.filters,'after',new_filters));
  UPDATE audiences SET filters=new_filters WHERE workspace_id=ws AND id=aud.id;
 END LOOP;
 undo:=undo||jsonb_build_object('audience_filters',aud_undo);
 DELETE FROM audience_members a USING audience_members b WHERE a.workspace_id=ws AND b.workspace_id=ws AND a.audience_id=b.audience_id AND a.company_entity_id=merged AND b.company_entity_id=kept AND a.person_entity_id IS NULL AND b.person_entity_id IS NULL AND a.lead_id IS NULL AND b.lead_id IS NULL;
 FOREACH t IN ARRAY ARRAY['leads','person_entities','person_employments','workbook_rows','audience_members','audience_membership_events','watch_subscriptions','signals','outreach_enrollments','outreach_sends','destination_deliveries','destination_inbound_receipts','playbook_results'] LOOP
  EXECUTE format('UPDATE %I SET company_entity_id=$1 WHERE workspace_id=$2 AND company_entity_id=$3',t) USING kept,ws,merged;
 END LOOP;
 UPDATE workbook_rows SET canonical_entity_id=kept WHERE workspace_id=ws AND canonical_entity_id=merged;
 UPDATE audiences a SET member_count=(SELECT count(*) FROM audience_members m WHERE m.workspace_id=ws AND m.audience_id=a.id) WHERE a.workspace_id=ws;
 UPDATE company_entities SET record_version=record_version+1 WHERE workspace_id=ws AND id=kept RETURNING record_version INTO v;
 PERFORM set_config('opengtm.record_repointing',coalesce(old_repoint,''),true);PERFORM set_config('opengtm.record_source',coalesce(old_source,''),true);
 RETURN undo||jsonb_build_object('expected_kept_version',v);
END $_$;

--
-- Name: opengtm_record_merge_data(json, json); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_merge_data(base json, patch json) RETURNS json
    LANGUAGE sql IMMUTABLE
    AS $$
 WITH args AS (
  SELECT CASE WHEN json_typeof(base)='object' THEN base ELSE '{}'::json END AS b,
         CASE WHEN json_typeof(patch)='object' THEN patch ELSE '{}'::json END AS p
 ), entries AS (
  SELECT old.key,CASE WHEN a.p::jsonb?old.key THEN (SELECT value FROM json_each(a.p) changed WHERE changed.key=old.key LIMIT 1) ELSE old.value END AS value,old.ord
  FROM args a,json_each(a.b) WITH ORDINALITY old(key,value,ord)
  UNION ALL
  SELECT added.key,added.value,added.ord+2147483647
  FROM args a,json_each(a.p) WITH ORDINALITY added(key,value,ord) WHERE NOT(a.b::jsonb?added.key)
 ) SELECT coalesce(('{'||string_agg(to_json(key)::text||': '||value::text,', ' ORDER BY ord)||'}')::json,'{}'::json) FROM entries
$$;

--
-- Name: opengtm_record_overlays(text, text, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_overlays(ws text, wb text, overlays jsonb, facts jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE result jsonb:=coalesce(overlays,'{}');col jsonb;key text;field text;cell jsonb;BEGIN
 IF ws IS DISTINCT FROM current_setting('app.workspace_id',true) OR facts='{}'::jsonb THEN RETURN result; END IF;
 FOR col IN SELECT jsonb_array_elements(coalesce(columns_config::jsonb,'[]')) FROM workbooks WHERE id=wb AND workspace_id=ws LOOP
  key:=col->>'id';field:=col->>'target_field';
  IF field IS NULL OR field='' OR NOT(facts?field) OR col->>'type' NOT IN ('enrichment','waterfall','ai_formula','research','http','agent') THEN CONTINUE; END IF;
  cell:=result->key;
  IF jsonb_typeof(cell)='object' THEN
   cell:=cell||jsonb_build_object('observed_value',cell->'value','value',facts->field,'shared_record_value',true);
  ELSE CONTINUE; END IF;
  result:=jsonb_set(result,ARRAY[key],cell,true);
 END LOOP;
 RETURN result;
END $$;

--
-- Name: opengtm_record_priority(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_priority(src text) RETURNS integer
    LANGUAGE sql IMMUTABLE
    AS $$
 SELECT CASE WHEN src='manual' THEN 100 WHEN src LIKE 'import:%' THEN 50 WHEN src='migration:workbook' THEN 5 WHEN src LIKE 'migration%' THEN 10 ELSE 20 END
$$;

--
-- Name: opengtm_record_restore_company(text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_restore_company(ws text, undo jsonb) RETURNS void
    LANGUAGE plpgsql
    AS $_$
DECLARE kept text:=undo->>'kept';merged text:=undo->>'merged';t text;rows jsonb;r jsonb;v bigint;old_repoint text;BEGIN
 PERFORM opengtm_record_workspace(ws);
 SELECT record_version INTO v FROM company_entities WHERE workspace_id=ws AND id=kept FOR UPDATE;
 IF v IS DISTINCT FROM (undo->>'expected_kept_version')::bigint THEN RAISE EXCEPTION 'accepted company facts changed after this merge; review before splitting' USING ERRCODE='40001'; END IF;
 IF NOT EXISTS(SELECT 1 FROM company_entities WHERE workspace_id=ws AND id=merged) THEN RAISE EXCEPTION 'restored company not found' USING ERRCODE='P0002'; END IF;
 old_repoint:=current_setting('opengtm.record_repointing',true);PERFORM set_config('opengtm.record_repointing','true',true);
 UPDATE company_entities SET accepted_fields=undo->'kept_fields',record_version=record_version+1 WHERE workspace_id=ws AND id=kept;
 UPDATE company_entities SET accepted_fields=undo->'merged_fields',record_version=(undo->>'merged_version')::bigint+1 WHERE workspace_id=ws AND id=merged;
 DELETE FROM record_field_owners WHERE workspace_id=ws AND record_type='company' AND record_id IN (kept,merged);
 INSERT INTO record_field_owners SELECT * FROM jsonb_populate_recordset(NULL::record_field_owners,coalesce(undo->'owners','[]')) WHERE workspace_id=ws;
 DELETE FROM record_observations WHERE workspace_id=ws AND record_type='company' AND record_id=merged;
 UPDATE record_observations SET record_id=merged WHERE workspace_id=ws AND id IN (SELECT value::bigint FROM jsonb_array_elements_text(coalesce(undo->'observations','[]')));
 FOR r IN SELECT * FROM jsonb_array_elements(coalesce(undo->'external_ids','[]')) LOOP
  UPDATE record_external_identities SET record_id=merged WHERE workspace_id=ws AND source=r->>'source' AND record_type='company' AND external_id=r->>'external_id' AND record_id=kept;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['leads','person_entities','person_employments','workbook_rows','audience_members','audience_membership_events','watch_subscriptions','signals','outreach_enrollments','outreach_sends','destination_deliveries','destination_inbound_receipts','playbook_results'] LOOP
  rows:=coalesce(undo->t,'[]');
  EXECUTE format('UPDATE %I SET company_entity_id=$1 WHERE workspace_id=$2 AND company_entity_id=$3 AND id::text IN (SELECT value->>''id'' FROM jsonb_array_elements($4))',t) USING merged,ws,kept,rows;
  IF t='audience_members' THEN
   FOR r IN SELECT * FROM jsonb_array_elements(rows) LOOP
    IF NOT EXISTS(SELECT 1 FROM audience_members WHERE workspace_id=ws AND id=(r->>'id')::int) THEN
     INSERT INTO audience_members SELECT (jsonb_populate_record(NULL::audience_members,r)).*;
    END IF;
   END LOOP;
  END IF;
 END LOOP;
 FOR r IN SELECT * FROM jsonb_array_elements(coalesce(undo->'audience_filters','[]')) LOOP
  UPDATE audiences SET filters=r->'before' WHERE workspace_id=ws AND id=r->>'id' AND filters::jsonb=r->'after';
 END LOOP;
 UPDATE audiences a SET member_count=(SELECT count(*) FROM audience_members m WHERE m.workspace_id=ws AND m.audience_id=a.id) WHERE a.workspace_id=ws;
 PERFORM set_config('opengtm.record_repointing',coalesce(old_repoint,''),true);
END $_$;

--
-- Name: opengtm_record_row_data(text, text, jsonb, text, text, integer, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_row_data(ws text, wb text, original jsonb, cid text, pid text, eid integer, facts jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE result jsonb:=coalesce(original,'{}');keys text[];record_kind text;BEGIN
 IF ws IS DISTINCT FROM current_setting('app.workspace_id',true) OR (cid IS NULL AND pid IS NULL) THEN RETURN result; END IF;
 IF cid IS NOT NULL THEN
  SELECT array_agg(key) INTO keys FROM company_entities c,jsonb_object_keys(c.accepted_fields) key WHERE c.workspace_id=ws AND c.id=cid;
  result:=result-coalesce(keys,ARRAY[]::text[]);
 END IF;
 IF pid IS NOT NULL THEN
  SELECT array_agg(key) INTO keys FROM person_entities p,jsonb_object_keys(p.accepted_fields) key WHERE p.workspace_id=ws AND p.id=pid;
  result:=result-coalesce(keys,ARRAY[]::text[]);
 END IF;
 IF eid IS NOT NULL THEN
  SELECT array_agg(key) INTO keys FROM person_employments e,jsonb_object_keys(e.accepted_fields) key WHERE e.workspace_id=ws AND e.id=eid;
  result:=result-coalesce(keys,ARRAY[]::text[]);
 END IF;
 result:=result||facts;
 SELECT record_type INTO record_kind FROM workbooks WHERE workspace_id=ws AND id=wb;
 IF record_kind IS NULL THEN
  SELECT coalesce(jsonb_object_agg(key,result->key),'{}') INTO result FROM jsonb_object_keys(coalesce(original,'{}')) key;
 END IF;
 RETURN result;
END $$;

--
-- Name: opengtm_record_scope_enter(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_scope_enter() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE stack jsonb;BEGIN
 IF TG_TABLE_NAME IN ('company_entities','person_entities') THEN NEW.accepted_fields:=coalesce(NEW.accepted_fields,'{}');NEW.record_version:=coalesce(NEW.record_version,1);ELSIF TG_TABLE_NAME='person_employments' THEN NEW.accepted_fields:=coalesce(NEW.accepted_fields,'{}');END IF;
 IF TG_TABLE_NAME='company_entities' THEN NEW.record_name_key:=lower(trim(coalesce(NEW.accepted_fields->>'name',NEW.canonical_name))); END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) THEN RETURN NEW; END IF;
 stack:=coalesce(nullif(current_setting('opengtm.record_scope_stack',true),'')::jsonb,'[]');
 PERFORM set_config('opengtm.record_scope_stack',(stack||jsonb_build_array(coalesce(current_setting('app.workspace_id',true),'')))::text,true);
 PERFORM set_config('app.workspace_id',NEW.workspace_id,true);RETURN NEW;
END $$;

--
-- Name: opengtm_record_scope_exit(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_scope_exit() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE stack jsonb;BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) THEN RETURN NEW; END IF;
 stack:=coalesce(nullif(current_setting('opengtm.record_scope_stack',true),'')::jsonb,'[]');
 IF jsonb_array_length(stack)>0 THEN
  PERFORM set_config('app.workspace_id',stack->>-1,true);
  PERFORM set_config('opengtm.record_scope_stack',(stack-(jsonb_array_length(stack)-1))::text,true);
 END IF;RETURN NEW;
END $$;

--
-- Name: opengtm_record_subject_write(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_subject_write() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE c text;p text;links jsonb;person_name text;BEGIN
 PERFORM opengtm_record_workspace(NEW.workspace_id);
 IF NEW.lead_id IS NOT NULL AND NEW.lead_id>0 THEN
  SELECT company_entity_id,person_entity_id INTO c,p FROM leads WHERE workspace_id=NEW.workspace_id AND id=NEW.lead_id;
  IF FOUND THEN NEW.company_entity_id:=coalesce(NEW.company_entity_id,c);NEW.person_entity_id:=coalesce(NEW.person_entity_id,p);END IF;
 ELSIF NEW.company_entity_id IS NOT NULL OR NEW.person_entity_id IS NOT NULL THEN NEW.lead_id:=NULL;
 END IF;
 IF TG_TABLE_NAME='playbook_results' THEN
  NEW.subject_key:=coalesce(NEW.subject_key,CASE WHEN NEW.lead_id IS NOT NULL THEN 'lead:'||NEW.lead_id WHEN NEW.person_entity_id IS NOT NULL THEN 'person:'||NEW.person_entity_id ELSE 'company:'||NEW.company_entity_id END);
 END IF;
 IF TG_TABLE_NAME='outreach_sends' THEN
 IF NEW.enrollment_id IS NOT NULL THEN
  SELECT company_entity_id,person_entity_id INTO c,p FROM outreach_enrollments WHERE workspace_id=NEW.workspace_id AND id=NEW.enrollment_id;
  NEW.company_entity_id:=coalesce(NEW.company_entity_id,c);NEW.person_entity_id:=coalesce(NEW.person_entity_id,p);
  IF NEW.lead_id=0 THEN NEW.lead_id:=NULL; END IF;
 END IF;
 END IF;
 IF NEW.company_entity_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM company_entities WHERE workspace_id=NEW.workspace_id AND id=NEW.company_entity_id) THEN RAISE EXCEPTION 'company not found' USING ERRCODE='P0002'; END IF;
 IF NEW.person_entity_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM person_entities WHERE workspace_id=NEW.workspace_id AND id=NEW.person_entity_id) THEN RAISE EXCEPTION 'person not found' USING ERRCODE='P0002'; END IF;
 RETURN NEW;
END $$;

--
-- Name: opengtm_record_upsert(text, text, jsonb, text, text, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_upsert(ws text, kind text, payload jsonb, src text, external_key text DEFAULT ''::text, replace_values boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql
    AS $_$
#variable_conflict use_column
DECLARE subject_type ALIAS FOR $2; company_data jsonb; person_data jsonb; employment_data jsonb; cid text; pid text; eid integer;
 domain text; company_linkedin text; company_name text; person_name text; email text; linkedin text; identity_value text; identity_kind text;
 owner_id text; explicit_company text; explicit_person text; company_source text; company_external text; old_current text; employment_key text;
 result_fields jsonb; current_version bigint; candidate_count integer; relationship_priority integer; relationship_time timestamptz;prior_observed text; inherited_relationship boolean:=false; can_move boolean:=true; obs timestamptz:=now(); source_name text:=coalesce(nullif(src,''),'manual');
BEGIN
 PERFORM opengtm_record_workspace(ws);
 IF subject_type NOT IN ('company','person') THEN RAISE EXCEPTION 'record type must be company or person' USING ERRCODE='22023'; END IF;
 IF jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'record must be an object' USING ERRCODE='22023'; END IF;
 prior_observed:=current_setting('opengtm.record_observed_at',true);obs:=coalesce(nullif(payload->>'observed_at','')::timestamptz,now());PERFORM set_config('opengtm.record_observed_at',obs::text,true);
 company_data:=coalesce(payload->'company','{}');person_data:=coalesce(payload->'person','{}');employment_data:=coalesce(payload->'employment','{}');
 IF jsonb_typeof(company_data)<>'object' OR jsonb_typeof(person_data)<>'object' OR jsonb_typeof(employment_data)<>'object' THEN RAISE EXCEPTION 'record fields must be objects' USING ERRCODE='22023'; END IF;
 explicit_company:=nullif(payload->>'company_id','');explicit_person:=nullif(payload->>'person_id','');
 company_name:=nullif(trim(company_data->>'name'),'');domain:=nullif(opengtm_record_domain(coalesce(company_data->>'domain',company_data->>'website')),'');
 -- Keep inferred domains consistent with entities.IdentityDomain: a shared
 -- profile/directory host identifies a platform, not the company using it.
 IF NOT(company_data?'domain') AND EXISTS (
  SELECT 1 FROM unnest(string_to_array('facebook.com fb.com fb.me instagram.com linkedin.com twitter.com x.com youtube.com youtu.be tiktok.com pinterest.com threads.net wa.me whatsapp.com t.me linktr.ee linkin.bio beacons.ai carrd.co bio.link google.com goo.gl g.page bit.ly tinyurl.com ow.ly yelp.com tripadvisor.com justdial.com indiamart.com zomato.com swiggy.com amazon.com etsy.com ebay.com github.com medium.com substack.com notion.site crunchbase.com glassdoor.com indeed.com clutch.co g2.com wikipedia.org yellowpages.com angi.com houzz.com',' ')) shared(host)
  WHERE domain=host OR domain LIKE '%.'||host
 ) THEN domain:=NULL;END IF;
 company_linkedin:=nullif(lower(regexp_replace(regexp_replace(trim(company_data->>'linkedin_url'),'^https?://(www\.)?','','i'),'[/?#]+$','')),'');
 IF coalesce(company_linkedin,'') !~ '^linkedin\.com/(company|school|showcase)/[^/?#]+$' THEN company_linkedin:=NULL;END IF;
 company_source:=coalesce(nullif(payload->>'company_source',''),source_name);company_external:=nullif(payload->>'company_external_id','');
 -- Privileged legacy maintenance can bypass deletion triggers. Never resolve
 -- an import key to a record that no longer exists in this workspace.
 DELETE FROM record_external_identities r WHERE r.workspace_id=ws
  AND ((r.source=source_name AND r.external_id=external_key) OR (r.source=company_source AND r.external_id=company_external))
  AND ((r.record_type='company' AND NOT EXISTS(SELECT 1 FROM company_entities c WHERE c.workspace_id=ws AND c.id=r.record_id))
    OR (r.record_type='person' AND NOT EXISTS(SELECT 1 FROM person_entities p WHERE p.workspace_id=ws AND p.id=r.record_id)));
 IF company_external IS NOT NULL THEN
  SELECT record_id INTO cid FROM record_external_identities WHERE workspace_id=ws AND record_type='company' AND source=company_source AND external_id=company_external;
  IF cid IS NULL AND explicit_company IS NULL AND company_name IS NULL AND domain IS NULL THEN
   RAISE EXCEPTION 'linked company external ID was not found' USING ERRCODE='P0002';
  END IF;
 END IF;
 IF explicit_company IS NOT NULL THEN
  IF cid IS NOT NULL AND cid<>explicit_company THEN RAISE EXCEPTION 'company identity conflict' USING ERRCODE='23505'; END IF;
  SELECT id INTO cid FROM company_entities WHERE id=explicit_company AND workspace_id=ws;
  IF NOT FOUND THEN RAISE EXCEPTION 'company not found' USING ERRCODE='P0002'; END IF;
 END IF;
 IF subject_type='company' AND external_key<>'' AND cid IS NULL THEN
  SELECT record_id INTO cid FROM record_external_identities WHERE workspace_id=ws AND source=source_name AND record_type='company' AND external_id=external_key;
 END IF;
 IF cid IS NULL AND company_linkedin IS NOT NULL THEN
  SELECT entity_id INTO cid FROM company_identifiers i WHERE workspace_id=ws AND i.kind='linkedin' AND value=company_linkedin;
 END IF;
 IF cid IS NULL AND (domain IS NOT NULL OR company_name IS NOT NULL OR company_linkedin IS NOT NULL OR (subject_type='company' AND external_key<>'')) THEN
  identity_kind:=CASE WHEN domain IS NOT NULL THEN 'domain' WHEN company_linkedin IS NOT NULL THEN 'linkedin' WHEN company_name IS NOT NULL THEN 'record_name' ELSE 'external_record' END;
  identity_value:=coalesce(domain,company_linkedin,encode(sha256(convert_to(CASE WHEN company_name IS NOT NULL THEN lower(company_name)||'|'||coalesce(company_data->>'city','') ELSE source_name||'|'||external_key END,'UTF8')),'hex'));
  SELECT entity_id INTO cid FROM company_identifiers i WHERE workspace_id=ws AND i.kind=identity_kind AND value=identity_value;
  IF cid IS NULL AND company_name IS NOT NULL THEN
   SELECT min(id),count(*) INTO cid,candidate_count FROM company_entities WHERE workspace_id=ws AND record_name_key=lower(company_name) AND (nullif(company_data->>'city','') IS NULL OR lower(coalesce(accepted_fields->>'city',primary_city,''))=lower(company_data->>'city')) AND ((domain IS NULL AND company_linkedin IS NULL) OR (nullif(primary_domain,'') IS NULL AND NOT EXISTS(SELECT 1 FROM company_identifiers ci WHERE ci.workspace_id=ws AND ci.entity_id=company_entities.id AND ci.kind='linkedin')));
   IF candidate_count>1 THEN RAISE EXCEPTION 'ambiguous company name: provide a domain or company ID' USING ERRCODE='23505'; END IF;
  END IF;
  IF cid IS NULL THEN
   BEGIN
   cid:=gen_random_uuid()::text;
   INSERT INTO company_entities(id,workspace_id,canonical_name,primary_domain,identity_keys,fields,sources,source_agreement,corroboration_count,observation_count)
    VALUES(cid,ws,coalesce(company_name,domain,company_linkedin,'(unknown)'),domain,'{}','{}','[]','{}',1,1);
   INSERT INTO company_identifiers(workspace_id,kind,value,entity_id) VALUES(ws,identity_kind,identity_value,cid);
   EXCEPTION WHEN unique_violation THEN
    SELECT entity_id INTO cid FROM company_identifiers i WHERE workspace_id=ws AND i.kind=identity_kind AND value=identity_value;
    IF cid IS NULL THEN RAISE; END IF;
   END;
  END IF;
 END IF;
 IF cid IS NOT NULL THEN
  IF subject_type='company' AND payload ? 'expected_version' THEN
   SELECT record_version INTO current_version FROM company_entities WHERE workspace_id=ws AND id=cid FOR UPDATE;
   IF current_version IS DISTINCT FROM (payload->>'expected_version')::bigint THEN RAISE EXCEPTION 'record version conflict' USING ERRCODE='40001'; END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM company_entities WHERE workspace_id=ws AND id=cid) THEN RAISE EXCEPTION 'company not found' USING ERRCODE='P0002'; END IF;
  IF domain IS NOT NULL THEN
   SELECT entity_id INTO owner_id FROM company_identifiers i WHERE workspace_id=ws AND i.kind='domain' AND value=domain;
   IF owner_id IS NOT NULL AND owner_id<>cid THEN RAISE EXCEPTION 'company domain belongs to another record' USING ERRCODE='23505'; END IF;
   INSERT INTO company_identifiers(workspace_id,kind,value,entity_id) VALUES(ws,'domain',domain,cid) ON CONFLICT(workspace_id,kind,value) DO NOTHING;
   SELECT entity_id INTO owner_id FROM company_identifiers i WHERE workspace_id=ws AND i.kind='domain' AND value=domain;
   IF owner_id<>cid THEN RAISE EXCEPTION 'company domain belongs to another record' USING ERRCODE='23505'; END IF;
   company_data:=company_data||jsonb_build_object('domain',domain);
  END IF;
  IF company_linkedin IS NOT NULL THEN
   INSERT INTO company_identifiers(workspace_id,kind,value,entity_id) VALUES(ws,'linkedin',company_linkedin,cid) ON CONFLICT(workspace_id,kind,value) DO NOTHING;
   SELECT entity_id INTO owner_id FROM company_identifiers i WHERE workspace_id=ws AND i.kind='linkedin' AND value=company_linkedin;
   IF owner_id<>cid THEN RAISE EXCEPTION 'company LinkedIn belongs to another record' USING ERRCODE='23505'; END IF;
  END IF;
  result_fields:=opengtm_record_accept(ws,'company',cid,company_data,source_name,replace_values);
  company_name:=coalesce(result_fields->>'name',company_name);domain:=coalesce(result_fields->>'domain',domain);
  IF company_external IS NOT NULL THEN
   INSERT INTO record_external_identities(workspace_id,source,record_type,external_id,record_id) VALUES(ws,company_source,'company',company_external,cid)
    ON CONFLICT(workspace_id,source,record_type,external_id) DO UPDATE SET record_id=record_external_identities.record_id RETURNING record_id INTO owner_id;
   IF owner_id<>cid THEN RAISE EXCEPTION 'company external identity conflict' USING ERRCODE='23505'; END IF;
  END IF;
 END IF;
 IF subject_type='company' AND cid IS NULL THEN RAISE EXCEPTION 'a company needs a name, domain or existing ID' USING ERRCODE='22023'; END IF;
 IF subject_type='person' THEN
  person_name:=nullif(trim(coalesce(person_data->>'full_name',concat_ws(' ',person_data->>'first_name',person_data->>'last_name'))),'');
  email:=nullif(lower(trim(person_data->>'email')),'');linkedin:=nullif(lower(regexp_replace(regexp_replace(trim(person_data->>'linkedin_url'),'^https?://(www\.)?','','i'),'[/?#]+$','')),'');
  IF email IS NOT NULL AND email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
 IF source_name LIKE 'migration%' OR source_name IN ('import:legacy-leads','provider:legacy') OR source_name LIKE 'provider:collect:%' THEN
  email:=NULL;person_data:=person_data-'email';
 ELSE RAISE EXCEPTION 'invalid person email' USING ERRCODE='22023'; END IF;END IF;
  IF explicit_person IS NOT NULL THEN
   SELECT id INTO pid FROM person_entities WHERE workspace_id=ws AND id=explicit_person;
   IF NOT FOUND THEN RAISE EXCEPTION 'person not found' USING ERRCODE='P0002'; END IF;
  END IF;
  IF external_key<>'' THEN
   SELECT record_id INTO owner_id FROM record_external_identities WHERE workspace_id=ws AND source=source_name AND record_type='person' AND external_id=external_key;
   IF pid IS NOT NULL AND owner_id IS NOT NULL AND pid<>owner_id THEN RAISE EXCEPTION 'person external identity conflict' USING ERRCODE='23505'; END IF;
   pid:=coalesce(pid,owner_id);
  END IF;
  IF pid IS NULL THEN
   IF linkedin IS NOT NULL THEN identity_kind:='linkedin';identity_value:=linkedin;
   ELSIF email IS NOT NULL THEN identity_kind:='email';identity_value:=email;
   ELSIF external_key<>'' THEN identity_kind:='legacy_id';identity_value:=source_name||':'||external_key;
   ELSE RAISE EXCEPTION 'a person needs email, LinkedIn, external ID or existing ID' USING ERRCODE='22023'; END IF;
   SELECT person_id INTO pid FROM person_identifiers i WHERE workspace_id=ws AND i.kind=identity_kind AND value=identity_value;
   IF pid IS NULL AND email IS NOT NULL THEN SELECT person_id INTO pid FROM person_identifiers i WHERE workspace_id=ws AND i.kind='email' AND value=email; END IF;
   IF pid IS NULL THEN
    BEGIN
    pid:=gen_random_uuid()::text;
    INSERT INTO person_entities(id,workspace_id,full_name,company_entity_id,identity_keys,fields,corroboration_count)
     VALUES(pid,ws,coalesce(person_name,'(unknown)'),cid,'{}','{}',1);
    INSERT INTO person_identifiers(workspace_id,kind,value,person_id) VALUES(ws,identity_kind,identity_value,pid);
    EXCEPTION WHEN unique_violation THEN
     SELECT person_id INTO pid FROM person_identifiers i WHERE workspace_id=ws AND i.kind=identity_kind AND value=identity_value;
     IF pid IS NULL THEN RAISE; END IF;
    END;
   END IF;
  END IF;
  IF payload ? 'expected_version' THEN
   SELECT record_version INTO current_version FROM person_entities WHERE workspace_id=ws AND id=pid FOR UPDATE;
   IF current_version IS DISTINCT FROM (payload->>'expected_version')::bigint THEN RAISE EXCEPTION 'record version conflict' USING ERRCODE='40001'; END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM person_entities WHERE workspace_id=ws AND id=pid) THEN RAISE EXCEPTION 'person not found' USING ERRCODE='P0002'; END IF;
  FOR identity_kind,identity_value IN SELECT * FROM (VALUES ('linkedin',linkedin),('email',email)) AS ids(k,v) WHERE v IS NOT NULL LOOP
   SELECT person_id INTO owner_id FROM person_identifiers i WHERE workspace_id=ws AND i.kind=identity_kind AND value=identity_value;
   IF owner_id IS NOT NULL AND owner_id<>pid THEN RAISE EXCEPTION 'person identifier belongs to another record' USING ERRCODE='23505'; END IF;
   IF identity_kind='linkedin' AND EXISTS(SELECT 1 FROM person_identifiers i WHERE workspace_id=ws AND i.kind='linkedin' AND person_id=pid AND value<>identity_value) THEN
    RAISE EXCEPTION 'email owner has a different LinkedIn identity' USING ERRCODE='23505';
   END IF;
   INSERT INTO person_identifiers(workspace_id,kind,value,person_id) VALUES(ws,identity_kind,identity_value,pid) ON CONFLICT(workspace_id,kind,value) DO NOTHING;
   SELECT person_id INTO owner_id FROM person_identifiers i WHERE workspace_id=ws AND i.kind=identity_kind AND value=identity_value;
   IF owner_id<>pid THEN RAISE EXCEPTION 'person identifier belongs to another record' USING ERRCODE='23505'; END IF;
  END LOOP;
  IF person_name IS NOT NULL THEN person_data:=person_data||jsonb_build_object('full_name',person_name); END IF;
  IF email IS NOT NULL THEN person_data:=person_data||jsonb_build_object('email',email); END IF;
  result_fields:=opengtm_record_accept(ws,'person',pid,person_data,source_name,replace_values);
  IF cid IS NULL AND NOT coalesce((payload->>'end_employment')::boolean,false) THEN
   -- A person-only edit keeps the current relationship and can update the role
   -- without reapplying an old employer observation.
   inherited_relationship:=true;
   SELECT company_entity_id INTO cid FROM person_entities WHERE workspace_id=ws AND id=pid;
   SELECT id INTO eid FROM person_employments WHERE workspace_id=ws AND person_id=pid AND is_current<>0 ORDER BY last_observed_at DESC,id DESC LIMIT 1;
   IF employment_data<>'{}'::jsonb THEN
    IF eid IS NULL THEN
     INSERT INTO person_employments(workspace_id,person_id,company_key,company_entity_id,company_name,titles,source,first_observed_at,last_observed_at,is_current)
      VALUES(ws,pid,'unknown',NULL,'','[]',source_name,obs AT TIME ZONE 'UTC',obs AT TIME ZONE 'UTC',1)
      ON CONFLICT(workspace_id,person_id,company_key) DO UPDATE SET is_current=1,last_observed_at=excluded.last_observed_at,ended_at=NULL RETURNING id INTO eid;
    END IF;
    PERFORM opengtm_record_accept(ws,'employment',eid::text,employment_data,source_name,replace_values);
   END IF;
  END IF;
  IF coalesce((payload->>'end_employment')::boolean,false) THEN
   IF cid IS NOT NULL OR NOT replace_values THEN RAISE EXCEPTION 'ending employment requires an explicit person edit without a new company' USING ERRCODE='22023'; END IF;
   UPDATE person_employments SET is_current=0,ended_at=coalesce(ended_at,obs) WHERE workspace_id=ws AND person_id=pid AND is_current<>0;
   UPDATE person_entities SET company_entity_id=NULL,record_version=record_version+1 WHERE workspace_id=ws AND id=pid;
   INSERT INTO record_field_owners(workspace_id,record_type,record_id,field_name,source,priority,updated_at) VALUES(ws,'person',pid,'current_employment',source_name,100,obs) ON CONFLICT(workspace_id,record_type,record_id,field_name) DO UPDATE SET source=excluded.source,priority=excluded.priority,updated_at=excluded.updated_at;
   INSERT INTO record_observations(workspace_id,record_type,record_id,field_name,value,source,observed_at,accepted,reason) VALUES(ws,'person',pid,'current_employment','null',source_name,obs,true,'employment_ended');
  END IF;
  IF cid IS NOT NULL AND NOT inherited_relationship THEN
   SELECT company_entity_id INTO old_current FROM person_entities WHERE workspace_id=ws AND id=pid FOR UPDATE;
   SELECT priority,updated_at INTO relationship_priority,relationship_time FROM record_field_owners WHERE workspace_id=ws AND record_type='person' AND record_id=pid AND field_name='current_employment';
   can_move:=replace_values OR (old_current IS NULL AND relationship_priority IS NULL) OR old_current=cid OR (coalesce(relationship_priority,0)<=opengtm_record_priority(source_name) AND obs>=coalesce(relationship_time,obs));
   SELECT company_key INTO employment_key FROM person_employments WHERE workspace_id=ws AND person_id=pid
    AND (company_entity_id=cid OR (company_entity_id IS NULL AND (company_domain=domain OR lower(trim(company_name))=lower(trim(company_data->>'name')))))
    ORDER BY is_current DESC,last_observed_at DESC,id DESC LIMIT 1;
   INSERT INTO person_employments(workspace_id,person_id,company_key,company_entity_id,company_name,company_domain,title,titles,source,first_observed_at,last_observed_at,is_current)
    VALUES(ws,pid,coalesce(employment_key,'record:'||cid),cid,company_name,domain,employment_data->>'title','[]',source_name,obs AT TIME ZONE 'UTC',obs AT TIME ZONE 'UTC',CASE WHEN can_move THEN 1 ELSE 0 END)
    ON CONFLICT(workspace_id,person_id,company_key) DO UPDATE SET company_entity_id=excluded.company_entity_id,last_observed_at=greatest(person_employments.last_observed_at,excluded.last_observed_at),first_observed_at=least(person_employments.first_observed_at,excluded.first_observed_at),is_current=excluded.is_current,ended_at=CASE WHEN excluded.is_current=1 THEN NULL ELSE person_employments.ended_at END
    RETURNING id INTO eid;
   IF can_move THEN
    UPDATE person_employments SET is_current=0,ended_at=coalesce(ended_at,obs) WHERE workspace_id=ws AND person_id=pid AND id<>eid AND is_current<>0;
    UPDATE person_entities SET company_entity_id=cid,record_version=record_version+CASE WHEN old_current IS DISTINCT FROM cid THEN 1 ELSE 0 END WHERE workspace_id=ws AND id=pid;
    IF replace_values OR old_current IS DISTINCT FROM cid OR opengtm_record_priority(source_name)>=coalesce(relationship_priority,0) THEN
    INSERT INTO record_field_owners(workspace_id,record_type,record_id,field_name,source,priority,updated_at) VALUES(ws,'person',pid,'current_employment',source_name,opengtm_record_priority(source_name),obs) ON CONFLICT(workspace_id,record_type,record_id,field_name) DO UPDATE SET source=excluded.source,priority=excluded.priority,updated_at=excluded.updated_at;
    END IF;
   END IF;
   IF employment_data<>'{}'::jsonb THEN PERFORM opengtm_record_accept(ws,'employment',eid::text,employment_data,source_name,replace_values); END IF;
  END IF;
 END IF;
 IF external_key<>'' THEN
  INSERT INTO record_external_identities(workspace_id,source,record_type,external_id,record_id) VALUES(ws,source_name,subject_type,external_key,CASE WHEN subject_type='company' THEN cid ELSE pid END)
   ON CONFLICT(workspace_id,source,record_type,external_id) DO UPDATE SET record_id=record_external_identities.record_id RETURNING record_id INTO owner_id;
   IF owner_id IS DISTINCT FROM (CASE WHEN subject_type='company' THEN cid ELSE pid END) THEN RAISE EXCEPTION 'external identity conflict' USING ERRCODE='23505'; END IF;
 END IF;
 IF subject_type='person' THEN
  SELECT company_entity_id INTO cid FROM person_entities WHERE workspace_id=ws AND id=pid;
  SELECT id INTO eid FROM person_employments WHERE workspace_id=ws AND person_id=pid AND is_current<>0 ORDER BY last_observed_at DESC,id DESC LIMIT 1;
 END IF;
 PERFORM set_config('opengtm.record_observed_at',coalesce(prior_observed,''),true);
 RETURN jsonb_build_object('company_id',cid,'person_id',pid,'employment_id',eid,'fields',result_fields);
END $_$;

--
-- Name: opengtm_record_workbook_write(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_workbook_write() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE links jsonb;d jsonb;src text;subject text;oldlead record;patch jsonb;
BEGIN
 PERFORM opengtm_record_workspace(NEW.workspace_id);IF current_setting('opengtm.record_repointing',true)='true' THEN RETURN NEW; END IF;d:=coalesce(NEW.data::jsonb,'{}');
 SELECT record_type INTO subject FROM workbooks WHERE id=NEW.workbook_id AND workspace_id=NEW.workspace_id;
 patch:=nullif(current_setting('opengtm.record_patches',true),'')::jsonb->NEW.id::text;
 IF NEW.lead_id IS NOT NULL AND NEW.company_entity_id IS NULL AND NEW.person_entity_id IS NULL THEN
  SELECT * INTO oldlead FROM leads WHERE id=NEW.lead_id AND workspace_id=NEW.workspace_id;
  IF NOT FOUND AND subject IS NOT NULL AND coalesce(current_setting('opengtm.record_source',true),'') NOT LIKE 'migration%' AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) THEN RAISE EXCEPTION 'linked lead not found' USING ERRCODE='P0002'; END IF;
  NEW.company_entity_id:=coalesce(NEW.company_entity_id,oldlead.company_entity_id);NEW.person_entity_id:=coalesce(NEW.person_entity_id,oldlead.person_entity_id);
 END IF;
 IF NEW.person_entity_id IS NULL AND nullif(d->>'canonical_person_id','') IS NOT NULL THEN
  SELECT id INTO NEW.person_entity_id FROM person_entities WHERE workspace_id=NEW.workspace_id AND id=d->>'canonical_person_id';
 END IF;
 IF NEW.company_entity_id IS NULL AND NEW.canonical_entity_id IS NOT NULL THEN
  SELECT id INTO NEW.company_entity_id FROM company_entities WHERE workspace_id=NEW.workspace_id AND id=NEW.canonical_entity_id;
 END IF;
 IF TG_OP='INSERT' AND (NEW.company_entity_id IS NOT NULL OR NEW.person_entity_id IS NOT NULL) THEN
  IF NEW.company_entity_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM company_entities WHERE workspace_id=NEW.workspace_id AND id=NEW.company_entity_id) THEN RAISE EXCEPTION 'company not found' USING ERRCODE='P0002'; END IF;
  IF NEW.person_entity_id IS NOT NULL THEN
   SELECT company_entity_id INTO NEW.company_entity_id FROM person_entities WHERE workspace_id=NEW.workspace_id AND id=NEW.person_entity_id;
   IF NOT FOUND THEN RAISE EXCEPTION 'person not found' USING ERRCODE='P0002'; END IF;
   SELECT id INTO NEW.employment_id FROM person_employments WHERE workspace_id=NEW.workspace_id AND person_id=NEW.person_entity_id AND is_current<>0 ORDER BY last_observed_at DESC,id DESC LIMIT 1;
  END IF;
  IF subject IS NOT NULL THEN NEW.canonical_entity_id:=coalesce(NEW.canonical_entity_id,NEW.company_entity_id); END IF;RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND patch IS NULL AND (NEW.company_entity_id IS NOT NULL OR NEW.person_entity_id IS NOT NULL) AND NEW.data::jsonb IS NOT DISTINCT FROM OLD.data::jsonb AND NEW.company_entity_id IS NOT DISTINCT FROM OLD.company_entity_id AND NEW.person_entity_id IS NOT DISTINCT FROM OLD.person_entity_id THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND (NEW.company_entity_id IS NOT NULL OR NEW.person_entity_id IS NOT NULL) THEN
  IF patch IS NOT NULL THEN d:=patch; ELSE
   SELECT coalesce(jsonb_object_agg(n.key,n.value),'{}') INTO d FROM jsonb_each(d) n WHERE n.value IS DISTINCT FROM coalesce(OLD.data::jsonb,'{}')->n.key;
  END IF;
  IF NEW.person_entity_id IS NOT NULL THEN SELECT company_entity_id INTO NEW.company_entity_id FROM person_entities WHERE workspace_id=NEW.workspace_id AND id=NEW.person_entity_id; END IF;
 END IF;
 IF subject IS NULL AND NEW.company_entity_id IS NULL AND NEW.person_entity_id IS NULL AND EXISTS(SELECT 1 FROM jsonb_each(d) e WHERE e.key IN ('company','website','contact_person','full_name','email') AND jsonb_typeof(e.value) NOT IN ('string','null')) THEN RETURN NEW; END IF;
 IF NEW.company_entity_id IS NULL AND NEW.person_entity_id IS NULL AND nullif(d->>'company','') IS NULL AND nullif(d->>'website','') IS NULL AND nullif(d->>'contact_person','') IS NULL AND nullif(d->>'full_name','') IS NULL AND nullif(d->>'email','') IS NULL THEN RETURN NEW; END IF;
 -- An untyped legacy snapshot can contain only a weak name. Preserve that
 -- observation for review rather than selecting one of several real companies.
 IF subject IS NULL AND NEW.company_entity_id IS NULL AND NEW.person_entity_id IS NULL
  AND nullif(d->>'website','') IS NULL AND nullif(d->>'domain','') IS NULL
  AND (SELECT count(*) FROM company_entities WHERE workspace_id=NEW.workspace_id AND record_name_key=lower(trim(d->>'company')))>1 THEN RETURN NEW;END IF;
 -- Untyped workbooks permit arbitrary cell values. Keep those in NEW.data,
 -- but omit values that cannot be accepted as validated shared facts.
 IF subject IS NULL THEN
  IF d?'score' AND coalesce(d->>'score','')<>'' AND (d->>'score') !~ '^([0-9]|[1-9][0-9]|100)$' THEN d:=d-'score';END IF;
  IF d?'employee_count_exact' AND coalesce(d->>'employee_count_exact','')<>'' THEN
   IF (d->>'employee_count_exact') !~ '^[0-9]{1,10}$' THEN d:=d-'employee_count_exact';
   ELSIF (d->>'employee_count_exact')::numeric>1000000000 THEN d:=d-'employee_count_exact';END IF;
  END IF;
 END IF;
 src:=coalesce(nullif(current_setting('opengtm.record_source',true),''),CASE WHEN TG_OP='INSERT' THEN 'import:workbook' WHEN patch IS NOT NULL THEN 'manual' ELSE 'provider:workbook' END);
 links:=opengtm_record_ingest_flat(NEW.workspace_id,subject,d,src,'row:'||NEW.id,NEW.company_entity_id,NEW.person_entity_id,src='manual');
 NEW.company_entity_id:=links->>'company_id';IF subject IS NOT NULL THEN NEW.canonical_entity_id:=coalesce(NEW.canonical_entity_id,NEW.company_entity_id); END IF;NEW.person_entity_id:=links->>'person_id';NEW.employment_id:=(links->>'employment_id')::integer;RETURN NEW;
END $_$;

--
-- Name: opengtm_record_workspace(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.opengtm_record_workspace(ws text) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF ws IS NULL OR ws='' OR ws IS DISTINCT FROM current_setting('app.workspace_id',true) THEN
  RAISE EXCEPTION 'record workspace does not match transaction' USING ERRCODE='42501';
 END IF;
END $$;

--
-- Name: outreach_send_by_message_id(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.outreach_send_by_message_id(p_message_id text) RETURNS TABLE(workspace_id text, send_id integer, sequence_id text, enrollment_id integer, to_email text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
            SELECT s.workspace_id::text, s.id, s.sequence_id::text,
                   s.enrollment_id, s.to_email::text
            FROM public.outreach_sends s
            WHERE s.message_id = p_message_id
            ORDER BY s.id DESC
            LIMIT 1
        $$;

REVOKE ALL ON FUNCTION public.outreach_send_by_message_id(p_message_id text) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'yupcha_app') THEN
        GRANT EXECUTE ON FUNCTION public.outreach_send_by_message_id(p_message_id text) TO yupcha_app;
    END IF;
END
$$;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: alembic_version; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.alembic_version (
    version_num character varying(32) NOT NULL
);

--
-- Name: app_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_settings (
    key text NOT NULL,
    value text DEFAULT ''::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: audience_destinations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audience_destinations (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    audience_id character varying NOT NULL,
    name character varying(200) NOT NULL,
    destination_type character varying(32) NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    config json NOT NULL,
    field_map json NOT NULL,
    health_status character varying(20) DEFAULT 'unverified'::character varying NOT NULL,
    last_error text,
    last_success_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.audience_destinations FORCE ROW LEVEL SECURITY;

--
-- Name: audience_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audience_members (
    id integer NOT NULL,
    workspace_id character varying NOT NULL,
    audience_id character varying NOT NULL,
    lead_id integer,
    snapshot json NOT NULL,
    joined_at timestamp without time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp without time zone DEFAULT now() NOT NULL,
    refresh_token character varying(36),
    company_entity_id character varying,
    person_entity_id character varying
);

ALTER TABLE ONLY public.audience_members FORCE ROW LEVEL SECURITY;

--
-- Name: audience_members_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.audience_members_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: audience_members_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.audience_members_id_seq OWNED BY public.audience_members.id;

--
-- Name: audience_membership_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audience_membership_events (
    id integer NOT NULL,
    workspace_id character varying NOT NULL,
    audience_id character varying NOT NULL,
    lead_id integer,
    event_type character varying(16) NOT NULL,
    snapshot json NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    refresh_id character varying(36),
    company_entity_id character varying,
    person_entity_id character varying
);

ALTER TABLE ONLY public.audience_membership_events FORCE ROW LEVEL SECURITY;

--
-- Name: audience_membership_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.audience_membership_events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: audience_membership_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.audience_membership_events_id_seq OWNED BY public.audience_membership_events.id;

--
-- Name: audience_schedules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audience_schedules (
    audience_id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    next_refresh_at timestamp without time zone,
    enabled boolean DEFAULT true NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: audiences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audiences (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    name character varying(200) NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    filters json NOT NULL,
    member_count integer DEFAULT 0 NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    refreshed_at timestamp without time zone,
    refresh_enabled boolean DEFAULT true NOT NULL,
    refresh_interval_minutes integer DEFAULT 60 NOT NULL,
    next_refresh_at timestamp without time zone,
    refresh_health character varying(20) DEFAULT 'unverified'::character varying NOT NULL,
    last_refresh_error text,
    consecutive_refresh_failures integer DEFAULT 0 NOT NULL,
    record_type text DEFAULT 'company'::text NOT NULL,
    CONSTRAINT audiences_record_type_check CHECK ((record_type = ANY (ARRAY['company'::text, 'person'::text])))
);

ALTER TABLE ONLY public.audiences FORCE ROW LEVEL SECURITY;

--
-- Name: auth_pairings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auth_pairings (
    id character varying(36) NOT NULL,
    user_id integer NOT NULL,
    created_session_id character varying(36) NOT NULL,
    workspace_id character varying(64),
    amr json DEFAULT '[]'::json NOT NULL,
    code_hash character varying(64) NOT NULL,
    claim_hash character varying(64),
    verification_code character varying(8),
    device_label character varying(120) DEFAULT ''::character varying NOT NULL,
    platform character varying(16) DEFAULT 'unknown'::character varying NOT NULL,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    claimed_at timestamp with time zone,
    decided_at timestamp with time zone,
    used_at timestamp with time zone,
    session_id character varying(36)
);

--
-- Name: auth_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auth_sessions (
    id character varying(36) NOT NULL,
    user_id integer NOT NULL,
    workspace_id character varying(64),
    device_label character varying(120) DEFAULT ''::character varying NOT NULL,
    platform character varying(16) DEFAULT 'unknown'::character varying NOT NULL,
    auth_method character varying(16) DEFAULT 'pwd'::character varying NOT NULL,
    refresh_gen integer DEFAULT 0 NOT NULL,
    rotated_at timestamp with time zone,
    legacy_token_hash character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    revoked_reason character varying(32)
);

--
-- Name: cell_traces; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cell_traces (
    id integer NOT NULL,
    workbook_id character varying NOT NULL,
    lead_id integer NOT NULL,
    column_id character varying NOT NULL,
    goal character varying(512),
    steps json,
    outcome character varying(32),
    total_cost_usd json,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    workspace_id character varying NOT NULL
);

ALTER TABLE ONLY public.cell_traces FORCE ROW LEVEL SECURITY;

--
-- Name: cell_traces_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.cell_traces_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: cell_traces_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.cell_traces_id_seq OWNED BY public.cell_traces.id;

--
-- Name: chat_conversations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_conversations (
    id text NOT NULL,
    title text DEFAULT 'New Chat'::text NOT NULL,
    workspace_id character varying(64) NOT NULL,
    user_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.chat_conversations FORCE ROW LEVEL SECURITY;

--
-- Name: chat_memories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_memories (
    id bigint NOT NULL,
    user_id text NOT NULL,
    text text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL
);

--
-- Name: chat_memories_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.chat_memories_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: chat_memories_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.chat_memories_id_seq OWNED BY public.chat_memories.id;

--
-- Name: chat_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_messages (
    id text NOT NULL,
    conversation_id text NOT NULL,
    workspace_id character varying(64) NOT NULL,
    role text NOT NULL,
    content text DEFAULT ''::text NOT NULL,
    tool_data text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_chat_messages_role CHECK ((role = ANY (ARRAY['user'::text, 'assistant'::text, 'system'::text, 'tool'::text])))
);

ALTER TABLE ONLY public.chat_messages FORCE ROW LEVEL SECURITY;

--
-- Name: chat_tool_approvals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_tool_approvals (
    id text NOT NULL,
    workspace_id character varying(64) NOT NULL,
    user_id text NOT NULL,
    tool_call_json text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at_epoch bigint NOT NULL
);

ALTER TABLE ONLY public.chat_tool_approvals FORCE ROW LEVEL SECURITY;

--
-- Name: collection_job_stages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.collection_job_stages (
    id bigint NOT NULL,
    workspace_id text NOT NULL,
    job_id text NOT NULL,
    stage text NOT NULL,
    status text DEFAULT 'running'::text NOT NULL,
    input_count integer DEFAULT 0 NOT NULL,
    output_count integer DEFAULT 0 NOT NULL,
    rejected_count integer DEFAULT 0 NOT NULL,
    details text DEFAULT '{}'::text NOT NULL,
    started_at text DEFAULT ''::text NOT NULL,
    completed_at text DEFAULT ''::text NOT NULL
);

ALTER TABLE ONLY public.collection_job_stages FORCE ROW LEVEL SECURITY;

--
-- Name: collection_job_stages_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.collection_job_stages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: collection_job_stages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.collection_job_stages_id_seq OWNED BY public.collection_job_stages.id;

--
-- Name: collection_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.collection_jobs (
    id text NOT NULL,
    workspace_id text NOT NULL,
    query text NOT NULL,
    intent text DEFAULT 'market_search'::text NOT NULL,
    intent_details text DEFAULT '{}'::text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    tier integer DEFAULT 1 NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 3 NOT NULL,
    leads_found integer DEFAULT 0 NOT NULL,
    proxy_used text DEFAULT ''::text NOT NULL,
    error text DEFAULT ''::text NOT NULL,
    created_at text DEFAULT ''::text NOT NULL,
    started_at text DEFAULT ''::text NOT NULL,
    completed_at text DEFAULT ''::text NOT NULL
);

ALTER TABLE ONLY public.collection_jobs FORCE ROW LEVEL SECURITY;

--
-- Name: company_entities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.company_entities (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    canonical_name character varying(512) NOT NULL,
    primary_domain character varying(255),
    primary_phone character varying(64),
    primary_email character varying(255),
    primary_city character varying(128),
    identity_keys json,
    fields json,
    sources json,
    source_agreement json,
    corroboration_count integer,
    observation_count integer,
    first_seen timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    last_seen timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    accepted_fields jsonb DEFAULT '{}'::jsonb NOT NULL,
    record_version bigint DEFAULT 1 NOT NULL,
    record_name_key text DEFAULT ''::text NOT NULL
);

ALTER TABLE ONLY public.company_entities FORCE ROW LEVEL SECURITY;

--
-- Name: company_identifiers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.company_identifiers (
    id integer NOT NULL,
    workspace_id character varying NOT NULL,
    kind character varying(32) NOT NULL,
    value character varying(255) NOT NULL,
    entity_id character varying NOT NULL,
    created_at timestamp without time zone DEFAULT now()
);

ALTER TABLE ONLY public.company_identifiers FORCE ROW LEVEL SECURITY;

--
-- Name: company_identifiers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.company_identifiers_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: company_identifiers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.company_identifiers_id_seq OWNED BY public.company_identifiers.id;

--
-- Name: connector_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.connector_runs (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    workbook_id character varying NOT NULL,
    connector character varying(100) NOT NULL,
    status character varying(32) NOT NULL,
    query json,
    cursor json,
    requested_count integer NOT NULL,
    fetched_count integer NOT NULL,
    added_count integer NOT NULL,
    updated_count integer NOT NULL,
    skipped_count integer NOT NULL,
    pages_fetched integer NOT NULL,
    source_total integer,
    target_met boolean NOT NULL,
    exhausted boolean NOT NULL,
    error text,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now()
);

ALTER TABLE ONLY public.connector_runs FORCE ROW LEVEL SECURITY;

--
-- Name: contact_executions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contact_executions (
    id character varying(36) NOT NULL,
    workspace_id character varying(255) NOT NULL,
    action_id character varying(255) NOT NULL,
    contract_hash character varying(64) NOT NULL,
    status character varying(20) NOT NULL,
    started_at double precision NOT NULL,
    expires_at double precision NOT NULL,
    result json
);

--
-- Name: credit_ledger_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.credit_ledger_entries (
    id integer NOT NULL,
    workspace_id character varying(64) NOT NULL,
    amount_usd double precision NOT NULL,
    reason character varying(64) NOT NULL,
    run_id character varying(128),
    idempotency_key character varying(160),
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE ONLY public.credit_ledger_entries FORCE ROW LEVEL SECURITY;

--
-- Name: credit_ledger_entries_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.credit_ledger_entries_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: credit_ledger_entries_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.credit_ledger_entries_id_seq OWNED BY public.credit_ledger_entries.id;

--
-- Name: destination_deliveries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.destination_deliveries (
    id integer NOT NULL,
    workspace_id character varying NOT NULL,
    run_id character varying NOT NULL,
    destination_id character varying NOT NULL,
    lead_id integer,
    operation character varying(16) NOT NULL,
    idempotency_key character varying(255) NOT NULL,
    payload_fingerprint character varying(64) NOT NULL,
    status character varying(20) NOT NULL,
    attempts integer NOT NULL,
    external_id character varying,
    summary text,
    error text,
    delivered_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    payload json DEFAULT '{}'::json NOT NULL,
    person_entity_id character varying,
    company_entity_id character varying,
    subject_key text
);

ALTER TABLE ONLY public.destination_deliveries FORCE ROW LEVEL SECURITY;

--
-- Name: destination_deliveries_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.destination_deliveries_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: destination_deliveries_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.destination_deliveries_id_seq OWNED BY public.destination_deliveries.id;

--
-- Name: destination_inbound_receipts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.destination_inbound_receipts (
    id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    destination_id character varying NOT NULL,
    provider character varying(32) NOT NULL,
    external_event_id character varying(255) NOT NULL,
    external_record_id character varying(255),
    lead_id integer,
    status character varying(24) NOT NULL,
    conflict_policy character varying(24) NOT NULL,
    applied_fields json NOT NULL,
    ignored_fields json NOT NULL,
    payload_fingerprint character varying(64) NOT NULL,
    error text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    person_entity_id character varying,
    company_entity_id character varying
);

ALTER TABLE ONLY public.destination_inbound_receipts FORCE ROW LEVEL SECURITY;

--
-- Name: destination_inbound_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.destination_inbound_tokens (
    id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    destination_id character varying NOT NULL,
    token_hash character varying(64) NOT NULL,
    prefix character varying(20) NOT NULL,
    created_by integer,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    revoked_at timestamp without time zone,
    expires_at timestamp with time zone,
    last_used_at timestamp with time zone
);

--
-- Name: destination_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.destination_runs (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    destination_id character varying NOT NULL,
    status character varying(32) DEFAULT 'pending'::character varying NOT NULL,
    requested_by character varying,
    attempted integer DEFAULT 0 NOT NULL,
    succeeded integer DEFAULT 0 NOT NULL,
    failed integer DEFAULT 0 NOT NULL,
    skipped integer DEFAULT 0 NOT NULL,
    error text,
    started_at timestamp without time zone,
    finished_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.destination_runs FORCE ROW LEVEL SECURITY;

--
-- Name: email_data; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_data (
    id integer NOT NULL,
    name character varying,
    email character varying,
    source_link_id integer,
    created_at character varying,
    is_used boolean,
    tags character varying,
    notes text
);

--
-- Name: email_data_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.email_data_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: email_data_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.email_data_id_seq OWNED BY public.email_data.id;

--
-- Name: email_verify_cache; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_verify_cache (
    workspace_id text NOT NULL,
    email_hash text NOT NULL,
    result jsonb NOT NULL,
    cached_at timestamp without time zone NOT NULL,
    expires_at timestamp without time zone NOT NULL
);

ALTER TABLE ONLY public.email_verify_cache FORCE ROW LEVEL SECURITY;

--
-- Name: enrichment_cache; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.enrichment_cache (
    workspace_id text NOT NULL,
    cache_key text NOT NULL,
    field_name text NOT NULL,
    value jsonb,
    provider text,
    confidence double precision,
    cached_at timestamp without time zone NOT NULL,
    expires_at timestamp without time zone NOT NULL
);

ALTER TABLE ONLY public.enrichment_cache FORCE ROW LEVEL SECURITY;

--
-- Name: entity_blocking_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.entity_blocking_keys (
    id integer NOT NULL,
    key character varying(255) NOT NULL,
    entity_id character varying NOT NULL,
    workspace_id character varying NOT NULL
);

ALTER TABLE ONLY public.entity_blocking_keys FORCE ROW LEVEL SECURITY;

--
-- Name: entity_blocking_keys_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.entity_blocking_keys_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: entity_blocking_keys_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.entity_blocking_keys_id_seq OWNED BY public.entity_blocking_keys.id;

--
-- Name: entity_merge_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.entity_merge_log (
    id integer NOT NULL,
    kept_id character varying,
    merged_id character varying,
    reason character varying(255),
    score double precision,
    snapshot json,
    reverted integer,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    workspace_id character varying NOT NULL
);

ALTER TABLE ONLY public.entity_merge_log FORCE ROW LEVEL SECURITY;

--
-- Name: entity_merge_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.entity_merge_log_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: entity_merge_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.entity_merge_log_id_seq OWNED BY public.entity_merge_log.id;

--
-- Name: entity_review_pairs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.entity_review_pairs (
    id integer NOT NULL,
    entity_id character varying,
    candidate json,
    score double precision,
    reason character varying(255),
    status character varying(32),
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    workspace_id character varying NOT NULL
);

ALTER TABLE ONLY public.entity_review_pairs FORCE ROW LEVEL SECURITY;

--
-- Name: entity_review_pairs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.entity_review_pairs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: entity_review_pairs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.entity_review_pairs_id_seq OWNED BY public.entity_review_pairs.id;

--
-- Name: governance_audit_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.governance_audit_events (
    id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    actor_user_id integer,
    actor_role character varying(32) NOT NULL,
    method character varying(10) NOT NULL,
    route character varying(255) NOT NULL,
    resource_path character varying(500) NOT NULL,
    response_status integer NOT NULL,
    outcome character varying(20) NOT NULL,
    request_id character varying(64) NOT NULL,
    metadata_json json NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.governance_audit_events FORCE ROW LEVEL SECURITY;

--
-- Name: jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.jobs (
    id integer NOT NULL,
    type character varying,
    payload json,
    status character varying,
    priority integer,
    created_at timestamp without time zone,
    started_at timestamp without time zone,
    completed_at timestamp without time zone,
    error character varying,
    retry_count integer,
    max_retries integer,
    last_heartbeat timestamp without time zone,
    worker_id character varying,
    next_run_at timestamp without time zone,
    locked_at timestamp without time zone,
    fire_key character varying,
    workspace_id character varying,
    executor text DEFAULT 'go'::text NOT NULL,
    lease_token bigint DEFAULT '0'::bigint NOT NULL,
    CONSTRAINT ck_jobs_executor CHECK ((executor = ANY (ARRAY['python'::text, 'go'::text])))
);

--
-- Name: jobs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.jobs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: jobs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.jobs_id_seq OWNED BY public.jobs.id;

--
-- Name: leads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.leads (
    id integer NOT NULL,
    workspace_id character varying NOT NULL,
    company character varying NOT NULL,
    website character varying,
    email character varying,
    email_confidence character varying,
    email_provider character varying,
    phone character varying,
    phone_provider character varying,
    contact_person character varying,
    contact_title character varying,
    city character varying,
    state character varying,
    address character varying,
    specialization character varying,
    company_size character varying,
    employee_count_exact integer,
    description text,
    revenue_range character varying,
    founded_year character varying,
    founding_year character varying,
    industry_tags text,
    technologies text,
    funding_stage character varying,
    linkedin_url character varying,
    twitter_url character varying,
    facebook_url character varying,
    secondary_emails text,
    secondary_phones text,
    decision_makers text,
    glassdoor_rating character varying,
    hiring_signals text,
    enrichment_attempts integer,
    enrichment_waterfall text,
    last_funding_amount character varying,
    investors text,
    recent_news text,
    google_rating character varying,
    revenue_estimate character varying,
    email_verify character varying,
    email_presence character varying,
    source character varying,
    score integer,
    score_tier character varying,
    status character varying,
    yupcha_value_prop text,
    company_need text,
    notes text,
    created_at character varying,
    updated_at character varying,
    last_enriched_at character varying,
    search_tsv tsvector,
    company_size_basis character varying DEFAULT ''::character varying,
    field_provenance text,
    technographics text,
    source_url text,
    collection_job_id character varying,
    company_entity_id character varying,
    person_entity_id character varying,
    employment_id integer
);

ALTER TABLE ONLY public.leads FORCE ROW LEVEL SECURITY;

--
-- Name: leads_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.leads_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: leads_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.leads_id_seq OWNED BY public.leads.id;

--
-- Name: legacy_record_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.legacy_record_links (
    workspace_id character varying NOT NULL,
    lead_id integer NOT NULL,
    company_id character varying,
    person_id character varying,
    employment_id integer
);

ALTER TABLE ONLY public.legacy_record_links FORCE ROW LEVEL SECURITY;

--
-- Name: links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.links (
    id integer NOT NULL,
    url character varying,
    status character varying,
    created_at character varying,
    source character varying,
    updated_at character varying
);

--
-- Name: links_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.links_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: links_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.links_id_seq OWNED BY public.links.id;

--
-- Name: llm_usage_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.llm_usage_daily (
    id integer NOT NULL,
    workspace_id character varying NOT NULL,
    provider character varying(64) NOT NULL,
    model character varying(255) DEFAULT ''::character varying NOT NULL,
    date character varying(10) NOT NULL,
    calls integer DEFAULT 0 NOT NULL,
    prompt_tokens integer DEFAULT 0 NOT NULL,
    completion_tokens integer DEFAULT 0 NOT NULL,
    total_tokens integer DEFAULT 0 NOT NULL,
    rate_limit integer DEFAULT 0 NOT NULL,
    rate_remaining integer DEFAULT 0 NOT NULL,
    rate_reset character varying(255) DEFAULT ''::character varying NOT NULL,
    updated_at character varying NOT NULL
);

ALTER TABLE ONLY public.llm_usage_daily FORCE ROW LEVEL SECURITY;

--
-- Name: llm_usage_daily_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.llm_usage_daily_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: llm_usage_daily_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.llm_usage_daily_id_seq OWNED BY public.llm_usage_daily.id;

--
-- Name: mcp_audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_audit_log (
    id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    token_id character varying(36),
    user_id integer,
    tool_name character varying(100) NOT NULL,
    arguments_redacted json NOT NULL,
    idempotency_key character varying(128),
    result_status character varying(20) DEFAULT 'ok'::character varying NOT NULL,
    error text,
    estimated_cost_usd double precision DEFAULT '0'::double precision NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.mcp_audit_log FORCE ROW LEVEL SECURITY;

--
-- Name: mcp_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_tokens (
    id character varying(36) NOT NULL,
    token_hash character varying(64) NOT NULL,
    prefix character varying(20) NOT NULL,
    name character varying(200) DEFAULT ''::character varying NOT NULL,
    user_id integer NOT NULL,
    workspace_id character varying(64) NOT NULL,
    capabilities json NOT NULL,
    expires_at timestamp with time zone,
    revoked_at timestamp with time zone,
    last_used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by integer
);

--
-- Name: outreach_drafts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.outreach_drafts (
    id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    action_idempotency_key character varying(255) NOT NULL,
    conversation_id character varying(64) NOT NULL,
    source_action_id character varying(255) NOT NULL,
    person_id character varying(80) NOT NULL,
    person_name character varying(200) NOT NULL,
    company character varying(200) NOT NULL,
    title character varying(240),
    to_email character varying(320) NOT NULL,
    contact_status character varying(20) NOT NULL,
    risky_approved boolean DEFAULT false NOT NULL,
    generic_inbox boolean DEFAULT false NOT NULL,
    is_role_address boolean DEFAULT false NOT NULL,
    subject character varying(300) NOT NULL,
    body_text text NOT NULL,
    sentence_evidence json NOT NULL,
    source_snapshot json NOT NULL,
    state character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    sent_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);

ALTER TABLE ONLY public.outreach_drafts FORCE ROW LEVEL SECURITY;

--
-- Name: outreach_enrollments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.outreach_enrollments (
    id integer NOT NULL,
    workspace_id character varying(64) NOT NULL,
    sequence_id character varying(36) NOT NULL,
    lead_id integer,
    to_email_snapshot character varying NOT NULL,
    consent_source character varying(120),
    consent_at timestamp with time zone,
    current_step integer,
    status character varying(20),
    next_send_at timestamp with time zone,
    sent_count integer,
    soft_bounce_count integer,
    last_sent_at timestamp with time zone,
    error text,
    person_entity_id character varying,
    company_entity_id character varying
);

ALTER TABLE ONLY public.outreach_enrollments FORCE ROW LEVEL SECURITY;

--
-- Name: outreach_enrollments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.outreach_enrollments_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: outreach_enrollments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.outreach_enrollments_id_seq OWNED BY public.outreach_enrollments.id;

--
-- Name: outreach_inbound_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.outreach_inbound_messages (
    id integer NOT NULL,
    workspace_id character varying(64) NOT NULL,
    imap_uid character varying(64) DEFAULT ''::character varying NOT NULL,
    uidvalidity character varying(64) DEFAULT ''::character varying NOT NULL,
    source_message_id character varying DEFAULT ''::character varying NOT NULL,
    matched_send_id integer,
    kind character varying(20),
    recipient character varying,
    diagnostic text,
    processed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now()
);

ALTER TABLE ONLY public.outreach_inbound_messages FORCE ROW LEVEL SECURITY;

--
-- Name: outreach_inbound_messages_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.outreach_inbound_messages_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: outreach_inbound_messages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.outreach_inbound_messages_id_seq OWNED BY public.outreach_inbound_messages.id;

--
-- Name: outreach_inbound_schedules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.outreach_inbound_schedules (
    workspace_id character varying(64) NOT NULL,
    next_poll_at timestamp with time zone,
    enabled boolean DEFAULT false NOT NULL,
    consecutive_failures integer DEFAULT 0 NOT NULL,
    uidvalidity character varying(64),
    last_uid character varying(64),
    updated_at timestamp with time zone DEFAULT now()
);

--
-- Name: outreach_schedules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.outreach_schedules (
    sequence_id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    next_tick_at timestamp with time zone,
    enabled boolean DEFAULT false NOT NULL,
    updated_at timestamp with time zone DEFAULT now()
);

--
-- Name: outreach_sends; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.outreach_sends (
    id integer NOT NULL,
    workspace_id character varying(64) NOT NULL,
    sequence_id character varying(36),
    enrollment_id integer,
    lead_id integer,
    step_number integer,
    to_email character varying NOT NULL,
    subject character varying,
    status character varying(20),
    skip_reason character varying(40),
    message_id character varying,
    idempotency_key character varying(255) NOT NULL,
    charged_usd double precision,
    migrated boolean DEFAULT false,
    error text,
    sent_at timestamp with time zone,
    opened_at timestamp with time zone,
    replied_at timestamp with time zone,
    bounced_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    person_entity_id character varying,
    company_entity_id character varying
);

ALTER TABLE ONLY public.outreach_sends FORCE ROW LEVEL SECURITY;

--
-- Name: outreach_sends_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.outreach_sends_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: outreach_sends_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.outreach_sends_id_seq OWNED BY public.outreach_sends.id;

--
-- Name: outreach_sequences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.outreach_sequences (
    id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    name character varying(200) NOT NULL,
    description text,
    steps json NOT NULL,
    status character varying(20),
    daily_limit integer,
    send_window_start integer,
    send_window_end integer,
    send_window_tz character varying(40),
    consent_basis character varying(40) DEFAULT ''::character varying NOT NULL,
    bounce_count integer DEFAULT 0,
    complaint_count integer DEFAULT 0,
    auto_paused boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);

ALTER TABLE ONLY public.outreach_sequences FORCE ROW LEVEL SECURITY;

--
-- Name: outreach_suppressions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.outreach_suppressions (
    id integer NOT NULL,
    workspace_id character varying(64) NOT NULL,
    email character varying NOT NULL,
    reason character varying(20),
    source character varying(40),
    locked boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now()
);

ALTER TABLE ONLY public.outreach_suppressions FORCE ROW LEVEL SECURITY;

--
-- Name: outreach_suppressions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.outreach_suppressions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: outreach_suppressions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.outreach_suppressions_id_seq OWNED BY public.outreach_suppressions.id;

--
-- Name: person_employments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.person_employments (
    id integer NOT NULL,
    workspace_id character varying NOT NULL,
    person_id character varying NOT NULL,
    company_key character varying(512) NOT NULL,
    company_entity_id character varying,
    company_name character varying(512),
    company_domain character varying(255),
    title character varying(512),
    titles json,
    source text,
    evidence_url character varying(1024),
    first_observed_at timestamp without time zone NOT NULL,
    last_observed_at timestamp without time zone NOT NULL,
    is_current integer DEFAULT 1 NOT NULL,
    accepted_fields jsonb DEFAULT '{}'::jsonb NOT NULL,
    ended_at timestamp with time zone
);

ALTER TABLE ONLY public.person_employments FORCE ROW LEVEL SECURITY;

--
-- Name: person_employments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.person_employments_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: person_employments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.person_employments_id_seq OWNED BY public.person_employments.id;

--
-- Name: person_entities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.person_entities (
    id character varying NOT NULL,
    full_name character varying(255) NOT NULL,
    company_entity_id character varying,
    identity_keys json,
    fields json,
    corroboration_count integer,
    first_seen timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    last_seen timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    workspace_id character varying NOT NULL,
    accepted_fields jsonb DEFAULT '{}'::jsonb NOT NULL,
    record_version bigint DEFAULT 1 NOT NULL
);

ALTER TABLE ONLY public.person_entities FORCE ROW LEVEL SECURITY;

--
-- Name: person_identifiers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.person_identifiers (
    id integer NOT NULL,
    workspace_id character varying NOT NULL,
    kind character varying(32) NOT NULL,
    value character varying(512) NOT NULL,
    person_id character varying NOT NULL,
    created_at timestamp without time zone DEFAULT now()
);

ALTER TABLE ONLY public.person_identifiers FORCE ROW LEVEL SECURITY;

--
-- Name: person_identifiers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.person_identifiers_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: person_identifiers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.person_identifiers_id_seq OWNED BY public.person_identifiers.id;

--
-- Name: person_intel; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.person_intel (
    id integer NOT NULL,
    linkedin_url character varying,
    username character varying,
    name character varying,
    headline character varying,
    location character varying,
    summary text,
    emails json,
    social_links json,
    articles json,
    mentions json,
    companies json,
    education json,
    skills json,
    raw_sources json,
    status character varying,
    created_at timestamp without time zone,
    updated_at timestamp without time zone
);

--
-- Name: person_intel_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.person_intel_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: person_intel_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.person_intel_id_seq OWNED BY public.person_intel.id;

--
-- Name: playbook_results; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.playbook_results (
    id integer NOT NULL,
    workspace_id character varying NOT NULL,
    run_id character varying NOT NULL,
    lead_id integer,
    status character varying(20) NOT NULL,
    value text NOT NULL,
    result_metadata json NOT NULL,
    error text,
    attempts integer NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    company_entity_id character varying,
    person_entity_id character varying,
    subject_key text
);

ALTER TABLE ONLY public.playbook_results FORCE ROW LEVEL SECURITY;

--
-- Name: playbook_results_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.playbook_results_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: playbook_results_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.playbook_results_id_seq OWNED BY public.playbook_results.id;

--
-- Name: playbook_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.playbook_runs (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    playbook_id character varying NOT NULL,
    audience_id character varying NOT NULL,
    status character varying(24) NOT NULL,
    prompt_version integer NOT NULL,
    prompt_snapshot text NOT NULL,
    max_members integer NOT NULL,
    attempted integer NOT NULL,
    succeeded integer NOT NULL,
    failed integer NOT NULL,
    error text,
    requested_by character varying,
    started_at timestamp without time zone,
    finished_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    steps_snapshot json DEFAULT '[]'::json NOT NULL
);

ALTER TABLE ONLY public.playbook_runs FORCE ROW LEVEL SECURITY;

--
-- Name: playbook_schedules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.playbook_schedules (
    playbook_id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    next_run_at timestamp without time zone,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: poll_budget_ledger; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.poll_budget_ledger (
    workspace_id character varying(64) NOT NULL,
    day date NOT NULL,
    n integer DEFAULT 0 NOT NULL,
    n_poll_now integer DEFAULT 0 NOT NULL
);

ALTER TABLE ONLY public.poll_budget_ledger FORCE ROW LEVEL SECURITY;

--
-- Name: provider_stats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_stats (
    id integer NOT NULL,
    provider character varying(100) NOT NULL,
    field character varying(100) NOT NULL,
    attempts integer,
    hits integer,
    total_confidence double precision,
    total_latency_ms double precision,
    total_cost_usd double precision,
    cooldown_until timestamp without time zone,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    accuracy_score double precision,
    accuracy_samples integer,
    accuracy_updated_at timestamp without time zone,
    consecutive_timeouts integer DEFAULT 0 NOT NULL,
    last_timeout_at timestamp without time zone
);

--
-- Name: provider_stats_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.provider_stats_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: provider_stats_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.provider_stats_id_seq OWNED BY public.provider_stats.id;

--
-- Name: push_devices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.push_devices (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id character varying NOT NULL,
    user_id integer NOT NULL,
    session_id character varying(36),
    platform text NOT NULL,
    token text NOT NULL,
    origin text DEFAULT ''::text NOT NULL,
    events text[] DEFAULT '{}'::text[] NOT NULL,
    show_details boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT push_devices_events_check CHECK ((events <@ ARRAY['run.completed'::text, 'run.failed'::text, 'draft.review'::text])),
    CONSTRAINT push_devices_platform_check CHECK ((platform = ANY (ARRAY['android'::text, 'ios'::text])))
);

ALTER TABLE ONLY public.push_devices FORCE ROW LEVEL SECURITY;

--
-- Name: record_external_identities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.record_external_identities (
    workspace_id character varying NOT NULL,
    source text NOT NULL,
    record_type text NOT NULL,
    external_id text NOT NULL,
    record_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT record_external_identities_record_type_check CHECK ((record_type = ANY (ARRAY['company'::text, 'person'::text])))
);

ALTER TABLE ONLY public.record_external_identities FORCE ROW LEVEL SECURITY;

--
-- Name: record_field_owners; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.record_field_owners (
    workspace_id character varying NOT NULL,
    record_type text NOT NULL,
    record_id text NOT NULL,
    field_name text NOT NULL,
    source text NOT NULL,
    priority integer NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.record_field_owners FORCE ROW LEVEL SECURITY;

--
-- Name: record_imports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.record_imports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id character varying NOT NULL,
    idempotency_key text NOT NULL,
    payload_hash text NOT NULL,
    source text NOT NULL,
    result jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.record_imports FORCE ROW LEVEL SECURITY;

--
-- Name: record_leads; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.record_leads WITH (security_invoker='true') AS
 SELECT r.id,
    r.workspace_id,
        CASE
            WHEN (f.fields ? 'company'::text) THEN ((f.fields ->> 'company'::text))::character varying
            ELSE r.company
        END AS company,
        CASE
            WHEN (f.fields ? 'website'::text) THEN ((f.fields ->> 'website'::text))::character varying
            ELSE r.website
        END AS website,
        CASE
            WHEN (f.fields ? 'email'::text) THEN ((f.fields ->> 'email'::text))::character varying
            ELSE r.email
        END AS email,
        CASE
            WHEN (f.fields ? 'email_confidence'::text) THEN ((f.fields ->> 'email_confidence'::text))::character varying
            ELSE r.email_confidence
        END AS email_confidence,
        CASE
            WHEN (f.fields ? 'email_provider'::text) THEN ((f.fields ->> 'email_provider'::text))::character varying
            ELSE r.email_provider
        END AS email_provider,
        CASE
            WHEN (f.fields ? 'phone'::text) THEN ((f.fields ->> 'phone'::text))::character varying
            ELSE r.phone
        END AS phone,
        CASE
            WHEN (f.fields ? 'phone_provider'::text) THEN ((f.fields ->> 'phone_provider'::text))::character varying
            ELSE r.phone_provider
        END AS phone_provider,
        CASE
            WHEN (f.fields ? 'contact_person'::text) THEN ((f.fields ->> 'contact_person'::text))::character varying
            ELSE r.contact_person
        END AS contact_person,
        CASE
            WHEN (f.fields ? 'contact_title'::text) THEN ((f.fields ->> 'contact_title'::text))::character varying
            ELSE r.contact_title
        END AS contact_title,
        CASE
            WHEN (f.fields ? 'city'::text) THEN ((f.fields ->> 'city'::text))::character varying
            ELSE r.city
        END AS city,
        CASE
            WHEN (f.fields ? 'state'::text) THEN ((f.fields ->> 'state'::text))::character varying
            ELSE r.state
        END AS state,
        CASE
            WHEN (f.fields ? 'address'::text) THEN ((f.fields ->> 'address'::text))::character varying
            ELSE r.address
        END AS address,
        CASE
            WHEN (f.fields ? 'specialization'::text) THEN ((f.fields ->> 'specialization'::text))::character varying
            ELSE r.specialization
        END AS specialization,
        CASE
            WHEN (f.fields ? 'company_size'::text) THEN ((f.fields ->> 'company_size'::text))::character varying
            ELSE r.company_size
        END AS company_size,
        CASE
            WHEN (f.fields ? 'employee_count_exact'::text) THEN ((f.fields ->> 'employee_count_exact'::text))::integer
            ELSE r.employee_count_exact
        END AS employee_count_exact,
        CASE
            WHEN (f.fields ? 'description'::text) THEN (f.fields ->> 'description'::text)
            ELSE r.description
        END AS description,
        CASE
            WHEN (f.fields ? 'revenue_range'::text) THEN ((f.fields ->> 'revenue_range'::text))::character varying
            ELSE r.revenue_range
        END AS revenue_range,
        CASE
            WHEN (f.fields ? 'founded_year'::text) THEN ((f.fields ->> 'founded_year'::text))::character varying
            ELSE r.founded_year
        END AS founded_year,
        CASE
            WHEN (f.fields ? 'founding_year'::text) THEN ((f.fields ->> 'founding_year'::text))::character varying
            ELSE r.founding_year
        END AS founding_year,
        CASE
            WHEN (f.fields ? 'industry_tags'::text) THEN (f.fields ->> 'industry_tags'::text)
            ELSE r.industry_tags
        END AS industry_tags,
        CASE
            WHEN (f.fields ? 'technologies'::text) THEN (f.fields ->> 'technologies'::text)
            ELSE r.technologies
        END AS technologies,
        CASE
            WHEN (f.fields ? 'funding_stage'::text) THEN ((f.fields ->> 'funding_stage'::text))::character varying
            ELSE r.funding_stage
        END AS funding_stage,
        CASE
            WHEN (f.fields ? 'linkedin_url'::text) THEN ((f.fields ->> 'linkedin_url'::text))::character varying
            ELSE r.linkedin_url
        END AS linkedin_url,
        CASE
            WHEN (f.fields ? 'twitter_url'::text) THEN ((f.fields ->> 'twitter_url'::text))::character varying
            ELSE r.twitter_url
        END AS twitter_url,
        CASE
            WHEN (f.fields ? 'facebook_url'::text) THEN ((f.fields ->> 'facebook_url'::text))::character varying
            ELSE r.facebook_url
        END AS facebook_url,
        CASE
            WHEN (f.fields ? 'secondary_emails'::text) THEN (f.fields ->> 'secondary_emails'::text)
            ELSE r.secondary_emails
        END AS secondary_emails,
        CASE
            WHEN (f.fields ? 'secondary_phones'::text) THEN (f.fields ->> 'secondary_phones'::text)
            ELSE r.secondary_phones
        END AS secondary_phones,
        CASE
            WHEN (f.fields ? 'decision_makers'::text) THEN (f.fields ->> 'decision_makers'::text)
            ELSE r.decision_makers
        END AS decision_makers,
        CASE
            WHEN (f.fields ? 'glassdoor_rating'::text) THEN ((f.fields ->> 'glassdoor_rating'::text))::character varying
            ELSE r.glassdoor_rating
        END AS glassdoor_rating,
        CASE
            WHEN (f.fields ? 'hiring_signals'::text) THEN (f.fields ->> 'hiring_signals'::text)
            ELSE r.hiring_signals
        END AS hiring_signals,
    r.enrichment_attempts,
    r.enrichment_waterfall,
        CASE
            WHEN (f.fields ? 'last_funding_amount'::text) THEN ((f.fields ->> 'last_funding_amount'::text))::character varying
            ELSE r.last_funding_amount
        END AS last_funding_amount,
        CASE
            WHEN (f.fields ? 'investors'::text) THEN (f.fields ->> 'investors'::text)
            ELSE r.investors
        END AS investors,
        CASE
            WHEN (f.fields ? 'recent_news'::text) THEN (f.fields ->> 'recent_news'::text)
            ELSE r.recent_news
        END AS recent_news,
        CASE
            WHEN (f.fields ? 'google_rating'::text) THEN ((f.fields ->> 'google_rating'::text))::character varying
            ELSE r.google_rating
        END AS google_rating,
        CASE
            WHEN (f.fields ? 'revenue_estimate'::text) THEN ((f.fields ->> 'revenue_estimate'::text))::character varying
            ELSE r.revenue_estimate
        END AS revenue_estimate,
        CASE
            WHEN (f.fields ? 'email_verify'::text) THEN ((f.fields ->> 'email_verify'::text))::character varying
            ELSE r.email_verify
        END AS email_verify,
        CASE
            WHEN (f.fields ? 'email_presence'::text) THEN ((f.fields ->> 'email_presence'::text))::character varying
            ELSE r.email_presence
        END AS email_presence,
    r.source,
        CASE
            WHEN (f.fields ? 'score'::text) THEN ((f.fields ->> 'score'::text))::integer
            ELSE r.score
        END AS score,
        CASE
            WHEN (f.fields ? 'score_tier'::text) THEN ((f.fields ->> 'score_tier'::text))::character varying
            ELSE r.score_tier
        END AS score_tier,
        CASE
            WHEN (f.fields ? 'status'::text) THEN ((f.fields ->> 'status'::text))::character varying
            ELSE r.status
        END AS status,
        CASE
            WHEN (f.fields ? 'yupcha_value_prop'::text) THEN (f.fields ->> 'yupcha_value_prop'::text)
            ELSE r.yupcha_value_prop
        END AS yupcha_value_prop,
        CASE
            WHEN (f.fields ? 'company_need'::text) THEN (f.fields ->> 'company_need'::text)
            ELSE r.company_need
        END AS company_need,
        CASE
            WHEN (f.fields ? 'notes'::text) THEN (f.fields ->> 'notes'::text)
            ELSE r.notes
        END AS notes,
    r.created_at,
    r.updated_at,
        CASE
            WHEN (f.fields ? 'last_enriched_at'::text) THEN ((f.fields ->> 'last_enriched_at'::text))::character varying
            ELSE r.last_enriched_at
        END AS last_enriched_at,
        CASE
            WHEN (f.fields ? 'search_tsv'::text) THEN ((f.fields ->> 'search_tsv'::text))::tsvector
            ELSE r.search_tsv
        END AS search_tsv,
        CASE
            WHEN (f.fields ? 'company_size_basis'::text) THEN ((f.fields ->> 'company_size_basis'::text))::character varying
            ELSE r.company_size_basis
        END AS company_size_basis,
    r.field_provenance,
        CASE
            WHEN (f.fields ? 'technographics'::text) THEN (f.fields ->> 'technographics'::text)
            ELSE r.technographics
        END AS technographics,
    r.source_url,
    r.collection_job_id,
        CASE
            WHEN (f.fields ? 'company_entity_id'::text) THEN ((f.fields ->> 'company_entity_id'::text))::character varying
            ELSE r.company_entity_id
        END AS company_entity_id,
        CASE
            WHEN (f.fields ? 'person_entity_id'::text) THEN ((f.fields ->> 'person_entity_id'::text))::character varying
            ELSE r.person_entity_id
        END AS person_entity_id,
        CASE
            WHEN (f.fields ? 'employment_id'::text) THEN ((f.fields ->> 'employment_id'::text))::integer
            ELSE r.employment_id
        END AS employment_id
   FROM (public.leads r
     CROSS JOIN LATERAL ( SELECT public.opengtm_record_flat((r.workspace_id)::text, (r.company_entity_id)::text, (r.person_entity_id)::text, r.employment_id) AS fields
         OFFSET 0) f);

--
-- Name: record_observations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.record_observations (
    id bigint NOT NULL,
    workspace_id character varying NOT NULL,
    record_type text NOT NULL,
    record_id text NOT NULL,
    field_name text NOT NULL,
    value jsonb,
    source text NOT NULL,
    observed_at timestamp with time zone DEFAULT now() NOT NULL,
    accepted boolean NOT NULL,
    reason text DEFAULT ''::text NOT NULL,
    CONSTRAINT record_observations_record_type_check CHECK ((record_type = ANY (ARRAY['company'::text, 'person'::text, 'employment'::text])))
);

ALTER TABLE ONLY public.record_observations FORCE ROW LEVEL SECURITY;

--
-- Name: record_observations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.record_observations ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.record_observations_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

--
-- Name: workbook_rows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workbook_rows (
    id integer NOT NULL,
    workbook_id character varying NOT NULL,
    "position" integer,
    data json,
    enrichments json,
    lead_id integer,
    canonical_entity_id character varying,
    corroboration_count integer,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    workspace_id character varying NOT NULL,
    source_provider character varying(100),
    source_record_id character varying(255),
    source_rank integer,
    source_fetched_at timestamp with time zone,
    company_entity_id character varying,
    person_entity_id character varying,
    employment_id integer
);

ALTER TABLE ONLY public.workbook_rows FORCE ROW LEVEL SECURITY;

--
-- Name: workbooks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workbooks (
    id character varying NOT NULL,
    name character varying(255) NOT NULL,
    description text,
    status character varying(50),
    workspace_id character varying NOT NULL,
    source_type character varying(50),
    source_config json,
    filter_criteria json,
    columns_config json,
    total_rows integer,
    completed_rows integer,
    sync_to_leads boolean,
    budget_max_usd double precision,
    budget_spent_usd double precision,
    refresh_policy json,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    last_run_at timestamp without time zone,
    action_idempotency_key character varying(255),
    record_type text,
    CONSTRAINT workbooks_record_type_check CHECK ((record_type = ANY (ARRAY['company'::text, 'person'::text])))
);

ALTER TABLE ONLY public.workbooks FORCE ROW LEVEL SECURITY;

--
-- Name: record_workbook_rows; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.record_workbook_rows WITH (security_invoker='true') AS
 SELECT r.id,
    r.workbook_id,
    r."position",
        CASE
            WHEN (( SELECT workbooks.record_type
               FROM public.workbooks
              WHERE (((workbooks.id)::text = (r.workbook_id)::text) AND ((workbooks.workspace_id)::text = (r.workspace_id)::text))) IS NULL) THEN r.data
            ELSE (public.opengtm_record_row_data((r.workspace_id)::text, (r.workbook_id)::text, (r.data)::jsonb, (r.company_entity_id)::text, (r.person_entity_id)::text, r.employment_id, f.fields))::json
        END AS data,
        CASE
            WHEN (( SELECT workbooks.record_type
               FROM public.workbooks
              WHERE (((workbooks.id)::text = (r.workbook_id)::text) AND ((workbooks.workspace_id)::text = (r.workspace_id)::text))) IS NULL) THEN r.enrichments
            ELSE (public.opengtm_record_overlays((r.workspace_id)::text, (r.workbook_id)::text, (r.enrichments)::jsonb, f.fields))::json
        END AS enrichments,
    r.lead_id,
    r.canonical_entity_id,
    r.corroboration_count,
    r.created_at,
    r.updated_at,
    r.workspace_id,
    r.source_provider,
    r.source_record_id,
    r.source_rank,
    r.source_fetched_at,
        CASE
            WHEN (f.fields ? 'company_entity_id'::text) THEN ((f.fields ->> 'company_entity_id'::text))::character varying
            ELSE r.company_entity_id
        END AS company_entity_id,
        CASE
            WHEN (f.fields ? 'person_entity_id'::text) THEN ((f.fields ->> 'person_entity_id'::text))::character varying
            ELSE r.person_entity_id
        END AS person_entity_id,
        CASE
            WHEN (f.fields ? 'employment_id'::text) THEN ((f.fields ->> 'employment_id'::text))::integer
            ELSE r.employment_id
        END AS employment_id
   FROM (public.workbook_rows r
     CROSS JOIN LATERAL ( SELECT public.opengtm_record_flat((r.workspace_id)::text, (r.company_entity_id)::text, (r.person_entity_id)::text, r.employment_id) AS fields
         OFFSET 0) f);

--
-- Name: record_workflows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.record_workflows (
    workspace_id character varying NOT NULL,
    record_type text NOT NULL,
    name text DEFAULT 'Default enrichment'::text NOT NULL,
    columns_config jsonb DEFAULT '[]'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT record_workflows_record_type_check CHECK ((record_type = ANY (ARRAY['company'::text, 'person'::text])))
);

ALTER TABLE ONLY public.record_workflows FORCE ROW LEVEL SECURITY;

--
-- Name: research_playbooks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.research_playbooks (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    name character varying(200) NOT NULL,
    description text NOT NULL,
    prompt_template text NOT NULL,
    output_format character varying(20) NOT NULL,
    max_steps integer NOT NULL,
    cell_budget_usd double precision NOT NULL,
    version integer NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    schedule_audience_id character varying,
    schedule_interval_minutes integer,
    next_run_at timestamp without time zone,
    steps json DEFAULT '[]'::json NOT NULL
);

ALTER TABLE ONLY public.research_playbooks FORCE ROW LEVEL SECURITY;

--
-- Name: retention_policies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.retention_policies (
    workspace_id character varying(64) NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    legal_hold boolean DEFAULT false NOT NULL,
    retention_days json NOT NULL,
    next_run_at timestamp without time zone,
    updated_by integer,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.retention_policies FORCE ROW LEVEL SECURITY;

--
-- Name: retention_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.retention_runs (
    id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    status character varying(24) NOT NULL,
    requested_by character varying(64),
    policy_snapshot json NOT NULL,
    deleted_counts json NOT NULL,
    error text,
    started_at timestamp without time zone,
    finished_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.retention_runs FORCE ROW LEVEL SECURITY;

--
-- Name: retention_schedules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.retention_schedules (
    workspace_id character varying(64) NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    next_run_at timestamp without time zone,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: scheduled_triggers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scheduled_triggers (
    trigger_id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    next_run_at timestamp with time zone,
    enabled boolean DEFAULT true NOT NULL,
    updated_at timestamp with time zone DEFAULT now()
);

--
-- Name: scrape_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scrape_history (
    id integer NOT NULL,
    url character varying,
    title character varying,
    method character varying,
    word_count integer,
    email_count integer,
    created_at character varying
);

--
-- Name: scrape_history_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.scrape_history_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: scrape_history_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.scrape_history_id_seq OWNED BY public.scrape_history.id;

--
-- Name: signals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signals (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    lead_id integer,
    company character varying,
    signal_type character varying,
    title character varying,
    description text,
    source character varying,
    source_url character varying,
    weight integer,
    created_at double precision,
    read boolean,
    company_entity_id character varying,
    person_entity_id character varying
);

ALTER TABLE ONLY public.signals FORCE ROW LEVEL SECURITY;

--
-- Name: source_health; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.source_health (
    name character varying(100) NOT NULL,
    state character varying(20) DEFAULT 'healthy'::character varying NOT NULL,
    consecutive_zero integer DEFAULT 0 NOT NULL,
    consecutive_nonzero integer DEFAULT 0 NOT NULL,
    last_yield integer,
    ewma_yield double precision,
    probes integer DEFAULT 0 NOT NULL,
    last_probe_at timestamp without time zone,
    last_ok_at timestamp without time zone,
    last_outage_at timestamp without time zone,
    disabled_at timestamp without time zone,
    disabled_reason character varying(50),
    manual_override boolean DEFAULT false NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);

--
-- Name: source_stats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.source_stats (
    id integer NOT NULL,
    source character varying(100) NOT NULL,
    region character varying(50) NOT NULL,
    runs integer,
    runs_with_output integer,
    emitted integer,
    survived_dedup integer,
    validated integer,
    reliability double precision,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);

--
-- Name: source_stats_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.source_stats_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: source_stats_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.source_stats_id_seq OWNED BY public.source_stats.id;

--
-- Name: trigger_action_results; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trigger_action_results (
    id integer NOT NULL,
    workspace_id character varying(64) NOT NULL,
    run_id character varying(36) NOT NULL,
    trigger_id character varying(36) NOT NULL,
    workbook_id character varying(36) NOT NULL,
    row_id character varying(36) NOT NULL,
    lead_id integer,
    action_index integer NOT NULL,
    action_type character varying(32) NOT NULL,
    idempotency_key character varying(255) NOT NULL,
    status character varying(20),
    skip_reason character varying(40),
    charged_usd double precision,
    result_summary text,
    error text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);

ALTER TABLE ONLY public.trigger_action_results FORCE ROW LEVEL SECURITY;

--
-- Name: trigger_action_results_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.trigger_action_results_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: trigger_action_results_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.trigger_action_results_id_seq OWNED BY public.trigger_action_results.id;

--
-- Name: trigger_cap_reservations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trigger_cap_reservations (
    id integer NOT NULL,
    workspace_id character varying(64) NOT NULL,
    trigger_id character varying(36) NOT NULL,
    day_utc character varying(10) NOT NULL,
    reserved_usd double precision NOT NULL,
    reserved_actions integer DEFAULT 1 NOT NULL,
    idempotency_key character varying(255) NOT NULL,
    state character varying(12) DEFAULT 'held'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);

ALTER TABLE ONLY public.trigger_cap_reservations FORCE ROW LEVEL SECURITY;

--
-- Name: trigger_cap_reservations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.trigger_cap_reservations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: trigger_cap_reservations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.trigger_cap_reservations_id_seq OWNED BY public.trigger_cap_reservations.id;

--
-- Name: trigger_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trigger_runs (
    id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    trigger_id character varying(36) NOT NULL,
    trigger_name_snapshot character varying(200),
    job_id integer,
    status character varying(20),
    fire_source character varying(32),
    fire_key character varying(200),
    sweep_cursor character varying(200),
    matched_rows integer,
    actions_attempted integer,
    actions_succeeded integer,
    actions_skipped integer,
    actions_failed integer,
    total_charged_usd double precision,
    error text,
    started_at timestamp with time zone DEFAULT now(),
    finished_at timestamp with time zone
);

ALTER TABLE ONLY public.trigger_runs FORCE ROW LEVEL SECURITY;

--
-- Name: triggers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.triggers (
    id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    name character varying(200) NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    trigger_type character varying(32) NOT NULL,
    trigger_config json NOT NULL,
    condition text,
    actions json NOT NULL,
    scope_workbook_ids json,
    stop_on_error boolean DEFAULT false NOT NULL,
    max_spend_usd_per_day double precision,
    max_actions_per_day integer,
    next_run_at timestamp with time zone,
    schedule_anchor timestamp with time zone,
    last_fired_at timestamp with time zone,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);

ALTER TABLE ONLY public.triggers FORCE ROW LEVEL SECURITY;

--
-- Name: user_active_workspace; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_active_workspace (
    user_id integer NOT NULL,
    workspace_id character varying(64) NOT NULL
);

--
-- Name: user_active_workspace_user_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.user_active_workspace_user_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: user_active_workspace_user_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.user_active_workspace_user_id_seq OWNED BY public.user_active_workspace.user_id;

--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id integer NOT NULL,
    username character varying,
    hashed_password character varying,
    is_active boolean,
    is_admin boolean,
    role character varying,
    profile_image character varying,
    last_login timestamp without time zone,
    created_at timestamp without time zone
);

--
-- Name: users_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.users_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: users_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;

--
-- Name: watch_schedules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.watch_schedules (
    watch_id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    next_poll_at timestamp with time zone,
    enabled boolean DEFAULT false NOT NULL,
    updated_at timestamp with time zone DEFAULT now()
);

--
-- Name: watch_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.watch_subscriptions (
    id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    kind character varying(20) NOT NULL,
    target character varying NOT NULL,
    resolved_cik character varying(10),
    lead_id integer,
    signal_types json,
    "interval" character varying(10) DEFAULT 'daily'::character varying,
    schedule_anchor timestamp with time zone,
    enabled boolean DEFAULT true NOT NULL,
    next_poll_at timestamp with time zone,
    cursor json,
    last_polled_at timestamp with time zone,
    last_error character varying,
    consecutive_failures integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now(),
    config json,
    company_entity_id character varying,
    person_entity_id character varying
);

ALTER TABLE ONLY public.watch_subscriptions FORCE ROW LEVEL SECURITY;

--
-- Name: workbook_activity; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workbook_activity (
    id integer NOT NULL,
    workbook_id character varying NOT NULL,
    kind character varying(50),
    message text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    workspace_id character varying NOT NULL
);

ALTER TABLE ONLY public.workbook_activity FORCE ROW LEVEL SECURITY;

--
-- Name: workbook_activity_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workbook_activity_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: workbook_activity_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workbook_activity_id_seq OWNED BY public.workbook_activity.id;

--
-- Name: workbook_enrichments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workbook_enrichments (
    id integer NOT NULL,
    workbook_id character varying NOT NULL,
    lead_id integer NOT NULL,
    column_id character varying(100) NOT NULL,
    value text,
    status character varying(50),
    provider character varying(100),
    error text,
    cell_metadata json,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    workspace_id character varying NOT NULL
);

ALTER TABLE ONLY public.workbook_enrichments FORCE ROW LEVEL SECURITY;

--
-- Name: workbook_enrichments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workbook_enrichments_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: workbook_enrichments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workbook_enrichments_id_seq OWNED BY public.workbook_enrichments.id;

--
-- Name: workbook_functions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workbook_functions (
    id text NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text,
    category text DEFAULT 'custom'::text,
    columns_chain jsonb DEFAULT '[]'::jsonb NOT NULL,
    version integer DEFAULT 1,
    usage_count integer DEFAULT 0,
    created_at double precision,
    updated_at double precision
);

--
-- Name: workbook_ingest_idempotency; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workbook_ingest_idempotency (
    id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    workbook_id character varying NOT NULL,
    idempotency_key character varying(128) NOT NULL,
    response json NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.workbook_ingest_idempotency FORCE ROW LEVEL SECURITY;

--
-- Name: workbook_ingest_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workbook_ingest_tokens (
    id character varying(36) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    workbook_id character varying NOT NULL,
    token_hash character varying(64) NOT NULL,
    prefix character varying(20) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_at timestamp with time zone,
    created_by integer
);

--
-- Name: workbook_rows_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workbook_rows_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: workbook_rows_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workbook_rows_id_seq OWNED BY public.workbook_rows.id;

--
-- Name: workbook_spend_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workbook_spend_attempts (
    id character varying(36) NOT NULL,
    workspace_id character varying(255) NOT NULL,
    workbook_id character varying(36) NOT NULL,
    run_id character varying(255) NOT NULL,
    row_identity character varying(255) NOT NULL,
    column_id character varying(255) NOT NULL,
    provider character varying(255) NOT NULL,
    attempt_key character varying(255) NOT NULL,
    contract_hash character varying(64) NOT NULL,
    status character varying(20) NOT NULL,
    reserved_microusd bigint NOT NULL,
    settled_microusd bigint,
    cost_basis json NOT NULL,
    created_at double precision NOT NULL,
    updated_at double precision NOT NULL,
    result json,
    CONSTRAINT ck_workbook_spend_nonnegative CHECK ((reserved_microusd >= 0)),
    CONSTRAINT ck_workbook_spend_settlement_nonnegative CHECK (((settled_microusd IS NULL) OR (settled_microusd >= 0))),
    CONSTRAINT ck_workbook_spend_status CHECK (((status)::text = ANY (ARRAY[('reserved'::character varying)::text, ('dispatched'::character varying)::text, ('settled'::character varying)::text, ('released'::character varying)::text, ('uncertain'::character varying)::text])))
);

ALTER TABLE ONLY public.workbook_spend_attempts FORCE ROW LEVEL SECURITY;

--
-- Name: workbook_views; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workbook_views (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    workbook_id character varying NOT NULL,
    name character varying(255) NOT NULL,
    config json,
    created_at timestamp without time zone DEFAULT now(),
    updated_at timestamp without time zone DEFAULT now()
);

ALTER TABLE ONLY public.workbook_views FORCE ROW LEVEL SECURITY;

--
-- Name: workspace_credits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_credits (
    workspace_id character varying(64) NOT NULL,
    balance_usd double precision NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE ONLY public.workspace_credits FORCE ROW LEVEL SECURITY;

--
-- Name: workspace_member_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_member_permissions (
    workspace_id character varying(64) NOT NULL,
    user_id integer NOT NULL,
    permission text NOT NULL,
    effect text NOT NULL,
    updated_at double precision NOT NULL,
    CONSTRAINT ck_wmp_effect CHECK ((effect = ANY (ARRAY['allow'::text, 'deny'::text])))
);

ALTER TABLE ONLY public.workspace_member_permissions FORCE ROW LEVEL SECURITY;

--
-- Name: workspace_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_members (
    workspace_id character varying(64) NOT NULL,
    user_id integer NOT NULL,
    role text DEFAULT 'member'::text NOT NULL,
    created_at double precision
);

--
-- Name: workspace_memory; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_memory (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id character varying NOT NULL,
    kind text NOT NULL,
    title text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    subject_type text,
    subject_id text,
    source text DEFAULT 'mcp'::text NOT NULL,
    created_by_token text,
    created_by_user integer,
    updated_by_token text,
    updated_by_user integer,
    archived_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT workspace_memory_body_check CHECK ((char_length(body) <= 8192)),
    CONSTRAINT workspace_memory_check CHECK (((subject_type IS NULL) = (subject_id IS NULL))),
    CONSTRAINT workspace_memory_kind_check CHECK ((kind = ANY (ARRAY['icp'::text, 'positioning'::text, 'persona'::text, 'playbook'::text, 'learning'::text, 'preference'::text, 'note'::text]))),
    CONSTRAINT workspace_memory_source_check CHECK ((source = ANY (ARRAY['mcp'::text, 'ui'::text, 'api'::text, 'copilot'::text]))),
    CONSTRAINT workspace_memory_subject_id_check CHECK ((char_length(subject_id) <= 255)),
    CONSTRAINT workspace_memory_subject_type_check CHECK ((subject_type = ANY (ARRAY['company'::text, 'person'::text, 'lead'::text, 'sequence'::text, 'workbook'::text, 'audience'::text]))),
    CONSTRAINT workspace_memory_tags_check CHECK ((cardinality(tags) <= 20)),
    CONSTRAINT workspace_memory_title_check CHECK (((char_length(title) >= 1) AND (char_length(title) <= 200)))
);

ALTER TABLE ONLY public.workspace_memory FORCE ROW LEVEL SECURITY;

--
-- Name: workspace_oidc_identities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_oidc_identities (
    workspace_id character varying(64) NOT NULL,
    issuer text NOT NULL,
    subject text NOT NULL,
    user_id integer NOT NULL,
    email text DEFAULT ''::text NOT NULL,
    created_at double precision NOT NULL
);

--
-- Name: workspace_scim_group_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_scim_group_members (
    workspace_id character varying(64) NOT NULL,
    group_id character varying(64) NOT NULL,
    user_id integer NOT NULL,
    created_at double precision NOT NULL
);

ALTER TABLE ONLY public.workspace_scim_group_members FORCE ROW LEVEL SECURITY;

--
-- Name: workspace_scim_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_scim_groups (
    id character varying(64) NOT NULL,
    workspace_id character varying(64) NOT NULL,
    external_id text DEFAULT ''::text NOT NULL,
    display_name text NOT NULL,
    created_at double precision NOT NULL,
    updated_at double precision NOT NULL
);

ALTER TABLE ONLY public.workspace_scim_groups FORCE ROW LEVEL SECURITY;

--
-- Name: workspace_scim_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_scim_tokens (
    workspace_id character varying(64) NOT NULL,
    token_hash text NOT NULL,
    token_prefix text NOT NULL,
    created_at double precision NOT NULL,
    expires_at double precision,
    last_used_at double precision,
    created_by integer
);

--
-- Name: workspace_scim_users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_scim_users (
    workspace_id character varying(64) NOT NULL,
    user_id integer NOT NULL,
    external_id text DEFAULT ''::text NOT NULL,
    display_name text DEFAULT ''::text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at double precision NOT NULL,
    updated_at double precision NOT NULL
);

ALTER TABLE ONLY public.workspace_scim_users FORCE ROW LEVEL SECURITY;

--
-- Name: workspace_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_settings (
    workspace_id character varying(64) NOT NULL,
    key text NOT NULL,
    value text DEFAULT ''::text NOT NULL
);

ALTER TABLE ONLY public.workspace_settings FORCE ROW LEVEL SECURITY;

--
-- Name: workspaces; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspaces (
    id character varying(64) NOT NULL,
    name text NOT NULL,
    slug text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    icon text DEFAULT '🏢'::text NOT NULL,
    owner_id integer,
    created_at double precision,
    updated_at double precision
);

--
-- Name: audience_members id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_members ALTER COLUMN id SET DEFAULT nextval('public.audience_members_id_seq'::regclass);

--
-- Name: audience_membership_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_membership_events ALTER COLUMN id SET DEFAULT nextval('public.audience_membership_events_id_seq'::regclass);

--
-- Name: cell_traces id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cell_traces ALTER COLUMN id SET DEFAULT nextval('public.cell_traces_id_seq'::regclass);

--
-- Name: chat_memories id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_memories ALTER COLUMN id SET DEFAULT nextval('public.chat_memories_id_seq'::regclass);

--
-- Name: collection_job_stages id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.collection_job_stages ALTER COLUMN id SET DEFAULT nextval('public.collection_job_stages_id_seq'::regclass);

--
-- Name: company_identifiers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.company_identifiers ALTER COLUMN id SET DEFAULT nextval('public.company_identifiers_id_seq'::regclass);

--
-- Name: credit_ledger_entries id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_ledger_entries ALTER COLUMN id SET DEFAULT nextval('public.credit_ledger_entries_id_seq'::regclass);

--
-- Name: destination_deliveries id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.destination_deliveries ALTER COLUMN id SET DEFAULT nextval('public.destination_deliveries_id_seq'::regclass);

--
-- Name: email_data id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_data ALTER COLUMN id SET DEFAULT nextval('public.email_data_id_seq'::regclass);

--
-- Name: entity_blocking_keys id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entity_blocking_keys ALTER COLUMN id SET DEFAULT nextval('public.entity_blocking_keys_id_seq'::regclass);

--
-- Name: entity_merge_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entity_merge_log ALTER COLUMN id SET DEFAULT nextval('public.entity_merge_log_id_seq'::regclass);

--
-- Name: entity_review_pairs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entity_review_pairs ALTER COLUMN id SET DEFAULT nextval('public.entity_review_pairs_id_seq'::regclass);

--
-- Name: jobs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs ALTER COLUMN id SET DEFAULT nextval('public.jobs_id_seq'::regclass);

--
-- Name: leads id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads ALTER COLUMN id SET DEFAULT nextval('public.leads_id_seq'::regclass);

--
-- Name: links id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.links ALTER COLUMN id SET DEFAULT nextval('public.links_id_seq'::regclass);

--
-- Name: llm_usage_daily id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.llm_usage_daily ALTER COLUMN id SET DEFAULT nextval('public.llm_usage_daily_id_seq'::regclass);

--
-- Name: outreach_enrollments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_enrollments ALTER COLUMN id SET DEFAULT nextval('public.outreach_enrollments_id_seq'::regclass);

--
-- Name: outreach_inbound_messages id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_inbound_messages ALTER COLUMN id SET DEFAULT nextval('public.outreach_inbound_messages_id_seq'::regclass);

--
-- Name: outreach_sends id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_sends ALTER COLUMN id SET DEFAULT nextval('public.outreach_sends_id_seq'::regclass);

--
-- Name: outreach_suppressions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_suppressions ALTER COLUMN id SET DEFAULT nextval('public.outreach_suppressions_id_seq'::regclass);

--
-- Name: person_employments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_employments ALTER COLUMN id SET DEFAULT nextval('public.person_employments_id_seq'::regclass);

--
-- Name: person_identifiers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_identifiers ALTER COLUMN id SET DEFAULT nextval('public.person_identifiers_id_seq'::regclass);

--
-- Name: person_intel id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_intel ALTER COLUMN id SET DEFAULT nextval('public.person_intel_id_seq'::regclass);

--
-- Name: playbook_results id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.playbook_results ALTER COLUMN id SET DEFAULT nextval('public.playbook_results_id_seq'::regclass);

--
-- Name: provider_stats id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_stats ALTER COLUMN id SET DEFAULT nextval('public.provider_stats_id_seq'::regclass);

--
-- Name: scrape_history id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_history ALTER COLUMN id SET DEFAULT nextval('public.scrape_history_id_seq'::regclass);

--
-- Name: source_stats id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_stats ALTER COLUMN id SET DEFAULT nextval('public.source_stats_id_seq'::regclass);

--
-- Name: trigger_action_results id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trigger_action_results ALTER COLUMN id SET DEFAULT nextval('public.trigger_action_results_id_seq'::regclass);

--
-- Name: trigger_cap_reservations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trigger_cap_reservations ALTER COLUMN id SET DEFAULT nextval('public.trigger_cap_reservations_id_seq'::regclass);

--
-- Name: user_active_workspace user_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_active_workspace ALTER COLUMN user_id SET DEFAULT nextval('public.user_active_workspace_user_id_seq'::regclass);

--
-- Name: users id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);

--
-- Name: workbook_activity id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_activity ALTER COLUMN id SET DEFAULT nextval('public.workbook_activity_id_seq'::regclass);

--
-- Name: workbook_enrichments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_enrichments ALTER COLUMN id SET DEFAULT nextval('public.workbook_enrichments_id_seq'::regclass);

--
-- Name: workbook_rows id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_rows ALTER COLUMN id SET DEFAULT nextval('public.workbook_rows_id_seq'::regclass);

--
-- Name: alembic_version alembic_version_pkc; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alembic_version
    ADD CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num);

--
-- Name: app_settings app_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_settings
    ADD CONSTRAINT app_settings_pkey PRIMARY KEY (key);

--
-- Name: audience_destinations audience_destinations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_destinations
    ADD CONSTRAINT audience_destinations_pkey PRIMARY KEY (id);

--
-- Name: audience_members audience_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_members
    ADD CONSTRAINT audience_members_pkey PRIMARY KEY (id);

--
-- Name: audience_membership_events audience_membership_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_membership_events
    ADD CONSTRAINT audience_membership_events_pkey PRIMARY KEY (id);

--
-- Name: audience_schedules audience_schedules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_schedules
    ADD CONSTRAINT audience_schedules_pkey PRIMARY KEY (audience_id);

--
-- Name: audiences audiences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audiences
    ADD CONSTRAINT audiences_pkey PRIMARY KEY (id);

--
-- Name: auth_pairings auth_pairings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_pairings
    ADD CONSTRAINT auth_pairings_pkey PRIMARY KEY (id);

--
-- Name: auth_sessions auth_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_pkey PRIMARY KEY (id);

--
-- Name: cell_traces cell_traces_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cell_traces
    ADD CONSTRAINT cell_traces_pkey PRIMARY KEY (id);

--
-- Name: chat_conversations chat_conversations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_conversations
    ADD CONSTRAINT chat_conversations_pkey PRIMARY KEY (id);

--
-- Name: chat_memories chat_memories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_memories
    ADD CONSTRAINT chat_memories_pkey PRIMARY KEY (id);

--
-- Name: chat_messages chat_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_pkey PRIMARY KEY (id);

--
-- Name: chat_tool_approvals chat_tool_approvals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_tool_approvals
    ADD CONSTRAINT chat_tool_approvals_pkey PRIMARY KEY (id);

--
-- Name: collection_job_stages collection_job_stages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.collection_job_stages
    ADD CONSTRAINT collection_job_stages_pkey PRIMARY KEY (id);

--
-- Name: collection_jobs collection_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.collection_jobs
    ADD CONSTRAINT collection_jobs_pkey PRIMARY KEY (id);

--
-- Name: company_entities company_entities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.company_entities
    ADD CONSTRAINT company_entities_pkey PRIMARY KEY (id);

--
-- Name: company_identifiers company_identifiers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.company_identifiers
    ADD CONSTRAINT company_identifiers_pkey PRIMARY KEY (id);

--
-- Name: connector_runs connector_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.connector_runs
    ADD CONSTRAINT connector_runs_pkey PRIMARY KEY (id);

--
-- Name: contact_executions contact_executions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_executions
    ADD CONSTRAINT contact_executions_pkey PRIMARY KEY (id);

--
-- Name: credit_ledger_entries credit_ledger_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_ledger_entries
    ADD CONSTRAINT credit_ledger_entries_pkey PRIMARY KEY (id);

--
-- Name: destination_deliveries destination_deliveries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.destination_deliveries
    ADD CONSTRAINT destination_deliveries_pkey PRIMARY KEY (id);

--
-- Name: destination_inbound_receipts destination_inbound_receipts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.destination_inbound_receipts
    ADD CONSTRAINT destination_inbound_receipts_pkey PRIMARY KEY (id);

--
-- Name: destination_inbound_tokens destination_inbound_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.destination_inbound_tokens
    ADD CONSTRAINT destination_inbound_tokens_pkey PRIMARY KEY (id);

--
-- Name: destination_runs destination_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.destination_runs
    ADD CONSTRAINT destination_runs_pkey PRIMARY KEY (id);

--
-- Name: email_data email_data_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_data
    ADD CONSTRAINT email_data_pkey PRIMARY KEY (id);

--
-- Name: email_verify_cache email_verify_cache_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_verify_cache
    ADD CONSTRAINT email_verify_cache_pkey PRIMARY KEY (workspace_id, email_hash);

--
-- Name: enrichment_cache enrichment_cache_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.enrichment_cache
    ADD CONSTRAINT enrichment_cache_pkey PRIMARY KEY (workspace_id, cache_key, field_name);

--
-- Name: entity_blocking_keys entity_blocking_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entity_blocking_keys
    ADD CONSTRAINT entity_blocking_keys_pkey PRIMARY KEY (id);

--
-- Name: entity_merge_log entity_merge_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entity_merge_log
    ADD CONSTRAINT entity_merge_log_pkey PRIMARY KEY (id);

--
-- Name: entity_review_pairs entity_review_pairs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entity_review_pairs
    ADD CONSTRAINT entity_review_pairs_pkey PRIMARY KEY (id);

--
-- Name: governance_audit_events governance_audit_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.governance_audit_events
    ADD CONSTRAINT governance_audit_events_pkey PRIMARY KEY (id);

--
-- Name: jobs jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT jobs_pkey PRIMARY KEY (id);

--
-- Name: leads leads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_pkey PRIMARY KEY (id);

--
-- Name: legacy_record_links legacy_record_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.legacy_record_links
    ADD CONSTRAINT legacy_record_links_pkey PRIMARY KEY (workspace_id, lead_id);

--
-- Name: links links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.links
    ADD CONSTRAINT links_pkey PRIMARY KEY (id);

--
-- Name: llm_usage_daily llm_usage_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.llm_usage_daily
    ADD CONSTRAINT llm_usage_daily_pkey PRIMARY KEY (id);

--
-- Name: mcp_audit_log mcp_audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_audit_log
    ADD CONSTRAINT mcp_audit_log_pkey PRIMARY KEY (id);

--
-- Name: mcp_tokens mcp_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tokens
    ADD CONSTRAINT mcp_tokens_pkey PRIMARY KEY (id);

--
-- Name: outreach_drafts outreach_drafts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_drafts
    ADD CONSTRAINT outreach_drafts_pkey PRIMARY KEY (id);

--
-- Name: outreach_enrollments outreach_enrollments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_enrollments
    ADD CONSTRAINT outreach_enrollments_pkey PRIMARY KEY (id);

--
-- Name: outreach_inbound_messages outreach_inbound_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_inbound_messages
    ADD CONSTRAINT outreach_inbound_messages_pkey PRIMARY KEY (id);

--
-- Name: outreach_inbound_schedules outreach_inbound_schedules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_inbound_schedules
    ADD CONSTRAINT outreach_inbound_schedules_pkey PRIMARY KEY (workspace_id);

--
-- Name: outreach_schedules outreach_schedules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_schedules
    ADD CONSTRAINT outreach_schedules_pkey PRIMARY KEY (sequence_id);

--
-- Name: outreach_sends outreach_sends_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_sends
    ADD CONSTRAINT outreach_sends_pkey PRIMARY KEY (id);

--
-- Name: outreach_sequences outreach_sequences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_sequences
    ADD CONSTRAINT outreach_sequences_pkey PRIMARY KEY (id);

--
-- Name: outreach_suppressions outreach_suppressions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_suppressions
    ADD CONSTRAINT outreach_suppressions_pkey PRIMARY KEY (id);

--
-- Name: person_employments person_employments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_employments
    ADD CONSTRAINT person_employments_pkey PRIMARY KEY (id);

--
-- Name: person_entities person_entities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_entities
    ADD CONSTRAINT person_entities_pkey PRIMARY KEY (id);

--
-- Name: person_identifiers person_identifiers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_identifiers
    ADD CONSTRAINT person_identifiers_pkey PRIMARY KEY (id);

--
-- Name: person_intel person_intel_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_intel
    ADD CONSTRAINT person_intel_pkey PRIMARY KEY (id);

--
-- Name: playbook_results playbook_results_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.playbook_results
    ADD CONSTRAINT playbook_results_pkey PRIMARY KEY (id);

--
-- Name: playbook_runs playbook_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.playbook_runs
    ADD CONSTRAINT playbook_runs_pkey PRIMARY KEY (id);

--
-- Name: playbook_schedules playbook_schedules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.playbook_schedules
    ADD CONSTRAINT playbook_schedules_pkey PRIMARY KEY (playbook_id);

--
-- Name: poll_budget_ledger poll_budget_ledger_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.poll_budget_ledger
    ADD CONSTRAINT poll_budget_ledger_pkey PRIMARY KEY (workspace_id, day);

--
-- Name: provider_stats provider_stats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_stats
    ADD CONSTRAINT provider_stats_pkey PRIMARY KEY (id);

--
-- Name: push_devices push_devices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_devices
    ADD CONSTRAINT push_devices_pkey PRIMARY KEY (id);

--
-- Name: push_devices push_devices_workspace_id_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_devices
    ADD CONSTRAINT push_devices_workspace_id_token_key UNIQUE (workspace_id, token);

--
-- Name: record_external_identities record_external_identities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.record_external_identities
    ADD CONSTRAINT record_external_identities_pkey PRIMARY KEY (workspace_id, source, record_type, external_id);

--
-- Name: record_field_owners record_field_owners_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.record_field_owners
    ADD CONSTRAINT record_field_owners_pkey PRIMARY KEY (workspace_id, record_type, record_id, field_name);

--
-- Name: record_imports record_imports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.record_imports
    ADD CONSTRAINT record_imports_pkey PRIMARY KEY (id);

--
-- Name: record_imports record_imports_workspace_id_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.record_imports
    ADD CONSTRAINT record_imports_workspace_id_idempotency_key_key UNIQUE (workspace_id, idempotency_key);

--
-- Name: record_observations record_observations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.record_observations
    ADD CONSTRAINT record_observations_pkey PRIMARY KEY (id);

--
-- Name: record_workflows record_workflows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.record_workflows
    ADD CONSTRAINT record_workflows_pkey PRIMARY KEY (workspace_id, record_type);

--
-- Name: research_playbooks research_playbooks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.research_playbooks
    ADD CONSTRAINT research_playbooks_pkey PRIMARY KEY (id);

--
-- Name: retention_policies retention_policies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.retention_policies
    ADD CONSTRAINT retention_policies_pkey PRIMARY KEY (workspace_id);

--
-- Name: retention_runs retention_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.retention_runs
    ADD CONSTRAINT retention_runs_pkey PRIMARY KEY (id);

--
-- Name: retention_schedules retention_schedules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.retention_schedules
    ADD CONSTRAINT retention_schedules_pkey PRIMARY KEY (workspace_id);

--
-- Name: scheduled_triggers scheduled_triggers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduled_triggers
    ADD CONSTRAINT scheduled_triggers_pkey PRIMARY KEY (trigger_id);

--
-- Name: scrape_history scrape_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_history
    ADD CONSTRAINT scrape_history_pkey PRIMARY KEY (id);

--
-- Name: signals signals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signals
    ADD CONSTRAINT signals_pkey PRIMARY KEY (id);

--
-- Name: source_health source_health_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_health
    ADD CONSTRAINT source_health_pkey PRIMARY KEY (name);

--
-- Name: source_stats source_stats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_stats
    ADD CONSTRAINT source_stats_pkey PRIMARY KEY (id);

--
-- Name: trigger_action_results trigger_action_results_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trigger_action_results
    ADD CONSTRAINT trigger_action_results_pkey PRIMARY KEY (id);

--
-- Name: trigger_cap_reservations trigger_cap_reservations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trigger_cap_reservations
    ADD CONSTRAINT trigger_cap_reservations_pkey PRIMARY KEY (id);

--
-- Name: trigger_runs trigger_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trigger_runs
    ADD CONSTRAINT trigger_runs_pkey PRIMARY KEY (id);

--
-- Name: triggers triggers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.triggers
    ADD CONSTRAINT triggers_pkey PRIMARY KEY (id);

--
-- Name: audience_destinations uq_audience_destinations_name; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_destinations
    ADD CONSTRAINT uq_audience_destinations_name UNIQUE (workspace_id, audience_id, name);

--
-- Name: audience_members uq_audience_members_audience_lead; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_members
    ADD CONSTRAINT uq_audience_members_audience_lead UNIQUE (audience_id, lead_id);

--
-- Name: audiences uq_audiences_workspace_name; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audiences
    ADD CONSTRAINT uq_audiences_workspace_name UNIQUE (workspace_id, name);

--
-- Name: trigger_cap_reservations uq_cap_reservation_idem; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trigger_cap_reservations
    ADD CONSTRAINT uq_cap_reservation_idem UNIQUE (workspace_id, idempotency_key);

--
-- Name: cell_traces uq_cell_trace; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cell_traces
    ADD CONSTRAINT uq_cell_trace UNIQUE (workbook_id, lead_id, column_id);

--
-- Name: company_identifiers uq_company_identifier; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.company_identifiers
    ADD CONSTRAINT uq_company_identifier UNIQUE (workspace_id, kind, value);

--
-- Name: contact_executions uq_contact_execution_action; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_executions
    ADD CONSTRAINT uq_contact_execution_action UNIQUE (workspace_id, action_id);

--
-- Name: destination_deliveries uq_destination_delivery_idem; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.destination_deliveries
    ADD CONSTRAINT uq_destination_delivery_idem UNIQUE (workspace_id, idempotency_key);

--
-- Name: destination_inbound_receipts uq_destination_inbound_event; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.destination_inbound_receipts
    ADD CONSTRAINT uq_destination_inbound_event UNIQUE (workspace_id, destination_id, external_event_id);

--
-- Name: workbook_enrichments uq_enrichment_cell; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_enrichments
    ADD CONSTRAINT uq_enrichment_cell UNIQUE (workbook_id, lead_id, column_id);

--
-- Name: outreach_enrollments uq_enroll_ws_seq_lead; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_enrollments
    ADD CONSTRAINT uq_enroll_ws_seq_lead UNIQUE (workspace_id, sequence_id, lead_id);

--
-- Name: outreach_inbound_messages uq_inbound_ws_srcmid; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_inbound_messages
    ADD CONSTRAINT uq_inbound_ws_srcmid UNIQUE (workspace_id, source_message_id);

--
-- Name: outreach_inbound_messages uq_inbound_ws_uid; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_inbound_messages
    ADD CONSTRAINT uq_inbound_ws_uid UNIQUE (workspace_id, uidvalidity, imap_uid);

--
-- Name: credit_ledger_entries uq_ledger_idempotency_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_ledger_entries
    ADD CONSTRAINT uq_ledger_idempotency_key UNIQUE (idempotency_key);

--
-- Name: llm_usage_daily uq_llm_usage_ws_provider_date; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.llm_usage_daily
    ADD CONSTRAINT uq_llm_usage_ws_provider_date UNIQUE (workspace_id, provider, date);

--
-- Name: mcp_audit_log uq_mcp_audit_ws_idem; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_audit_log
    ADD CONSTRAINT uq_mcp_audit_ws_idem UNIQUE (workspace_id, idempotency_key);

--
-- Name: outreach_drafts uq_outreach_draft_ws_action; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_drafts
    ADD CONSTRAINT uq_outreach_draft_ws_action UNIQUE (workspace_id, action_idempotency_key);

--
-- Name: outreach_sends uq_outreach_send_idem; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_sends
    ADD CONSTRAINT uq_outreach_send_idem UNIQUE (workspace_id, idempotency_key);

--
-- Name: person_employments uq_person_employment; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_employments
    ADD CONSTRAINT uq_person_employment UNIQUE (workspace_id, person_id, company_key);

--
-- Name: person_identifiers uq_person_identifier; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_identifiers
    ADD CONSTRAINT uq_person_identifier UNIQUE (workspace_id, kind, value);

--
-- Name: playbook_results uq_playbook_result_run_lead; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.playbook_results
    ADD CONSTRAINT uq_playbook_result_run_lead UNIQUE (workspace_id, run_id, lead_id);

--
-- Name: provider_stats uq_provider_field; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_stats
    ADD CONSTRAINT uq_provider_field UNIQUE (provider, field);

--
-- Name: research_playbooks uq_research_playbook_name; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.research_playbooks
    ADD CONSTRAINT uq_research_playbook_name UNIQUE (workspace_id, name);

--
-- Name: source_stats uq_source_region; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_stats
    ADD CONSTRAINT uq_source_region UNIQUE (source, region);

--
-- Name: outreach_suppressions uq_suppress_ws_email; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_suppressions
    ADD CONSTRAINT uq_suppress_ws_email UNIQUE (workspace_id, email);

--
-- Name: trigger_action_results uq_trigger_action_idem; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trigger_action_results
    ADD CONSTRAINT uq_trigger_action_idem UNIQUE (workspace_id, idempotency_key);

--
-- Name: watch_subscriptions uq_watch_ws_kind_target; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.watch_subscriptions
    ADD CONSTRAINT uq_watch_ws_kind_target UNIQUE (workspace_id, kind, target);

--
-- Name: workbook_ingest_idempotency uq_wb_ingest_idem; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_ingest_idempotency
    ADD CONSTRAINT uq_wb_ingest_idem UNIQUE (workbook_id, idempotency_key);

--
-- Name: workbook_rows uq_workbook_row_source_identity; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_rows
    ADD CONSTRAINT uq_workbook_row_source_identity UNIQUE (workbook_id, source_provider, source_record_id);

--
-- Name: workbook_spend_attempts uq_workbook_spend_attempt_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_spend_attempts
    ADD CONSTRAINT uq_workbook_spend_attempt_key UNIQUE (workspace_id, attempt_key);

--
-- Name: workbooks uq_workbooks_workspace_action_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbooks
    ADD CONSTRAINT uq_workbooks_workspace_action_key UNIQUE (workspace_id, action_idempotency_key);

--
-- Name: user_active_workspace user_active_workspace_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_active_workspace
    ADD CONSTRAINT user_active_workspace_pkey PRIMARY KEY (user_id);

--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

--
-- Name: watch_schedules watch_schedules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.watch_schedules
    ADD CONSTRAINT watch_schedules_pkey PRIMARY KEY (watch_id);

--
-- Name: watch_subscriptions watch_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.watch_subscriptions
    ADD CONSTRAINT watch_subscriptions_pkey PRIMARY KEY (id);

--
-- Name: workbook_activity workbook_activity_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_activity
    ADD CONSTRAINT workbook_activity_pkey PRIMARY KEY (id);

--
-- Name: workbook_enrichments workbook_enrichments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_enrichments
    ADD CONSTRAINT workbook_enrichments_pkey PRIMARY KEY (id);

--
-- Name: workbook_functions workbook_functions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_functions
    ADD CONSTRAINT workbook_functions_pkey PRIMARY KEY (id);

--
-- Name: workbook_ingest_idempotency workbook_ingest_idempotency_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_ingest_idempotency
    ADD CONSTRAINT workbook_ingest_idempotency_pkey PRIMARY KEY (id);

--
-- Name: workbook_ingest_tokens workbook_ingest_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_ingest_tokens
    ADD CONSTRAINT workbook_ingest_tokens_pkey PRIMARY KEY (id);

--
-- Name: workbook_rows workbook_rows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_rows
    ADD CONSTRAINT workbook_rows_pkey PRIMARY KEY (id);

--
-- Name: workbook_spend_attempts workbook_spend_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_spend_attempts
    ADD CONSTRAINT workbook_spend_attempts_pkey PRIMARY KEY (id);

--
-- Name: workbook_views workbook_views_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_views
    ADD CONSTRAINT workbook_views_pkey PRIMARY KEY (id);

--
-- Name: workbooks workbooks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbooks
    ADD CONSTRAINT workbooks_pkey PRIMARY KEY (id);

--
-- Name: workspace_credits workspace_credits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_credits
    ADD CONSTRAINT workspace_credits_pkey PRIMARY KEY (workspace_id);

--
-- Name: workspace_member_permissions workspace_member_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_member_permissions
    ADD CONSTRAINT workspace_member_permissions_pkey PRIMARY KEY (workspace_id, user_id, permission);

--
-- Name: workspace_members workspace_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_members
    ADD CONSTRAINT workspace_members_pkey PRIMARY KEY (workspace_id, user_id);

--
-- Name: workspace_memory workspace_memory_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_memory
    ADD CONSTRAINT workspace_memory_pkey PRIMARY KEY (id);

--
-- Name: workspace_oidc_identities workspace_oidc_identities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_oidc_identities
    ADD CONSTRAINT workspace_oidc_identities_pkey PRIMARY KEY (workspace_id, issuer, subject);

--
-- Name: workspace_oidc_identities workspace_oidc_identities_workspace_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_oidc_identities
    ADD CONSTRAINT workspace_oidc_identities_workspace_id_user_id_key UNIQUE (workspace_id, user_id);

--
-- Name: workspace_scim_group_members workspace_scim_group_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_scim_group_members
    ADD CONSTRAINT workspace_scim_group_members_pkey PRIMARY KEY (workspace_id, group_id, user_id);

--
-- Name: workspace_scim_groups workspace_scim_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_scim_groups
    ADD CONSTRAINT workspace_scim_groups_pkey PRIMARY KEY (id);

--
-- Name: workspace_scim_groups workspace_scim_groups_workspace_id_display_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_scim_groups
    ADD CONSTRAINT workspace_scim_groups_workspace_id_display_name_key UNIQUE (workspace_id, display_name);

--
-- Name: workspace_scim_tokens workspace_scim_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_scim_tokens
    ADD CONSTRAINT workspace_scim_tokens_pkey PRIMARY KEY (workspace_id);

--
-- Name: workspace_scim_users workspace_scim_users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_scim_users
    ADD CONSTRAINT workspace_scim_users_pkey PRIMARY KEY (workspace_id, user_id);

--
-- Name: workspace_settings workspace_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_settings
    ADD CONSTRAINT workspace_settings_pkey PRIMARY KEY (workspace_id, key);

--
-- Name: workspaces workspaces_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_pkey PRIMARY KEY (id);

--
-- Name: workspaces workspaces_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_slug_key UNIQUE (slug);

--
-- Name: audience_company_subject; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX audience_company_subject ON public.audience_members USING btree (audience_id, company_entity_id) WHERE ((lead_id IS NULL) AND (person_entity_id IS NULL) AND (company_entity_id IS NOT NULL));

--
-- Name: audience_person_subject; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX audience_person_subject ON public.audience_members USING btree (audience_id, person_entity_id) WHERE ((lead_id IS NULL) AND (person_entity_id IS NOT NULL));

--
-- Name: idx_chat_conv_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chat_conv_tenant ON public.chat_conversations USING btree (workspace_id, user_id, updated_at);

--
-- Name: idx_chat_messages_conv; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chat_messages_conv ON public.chat_messages USING btree (conversation_id, created_at);

--
-- Name: idx_chat_tool_approvals_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chat_tool_approvals_tenant ON public.chat_tool_approvals USING btree (workspace_id, user_id, created_at_epoch);

--
-- Name: ix_audience_destinations_audience_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_destinations_audience_id ON public.audience_destinations USING btree (audience_id);

--
-- Name: ix_audience_destinations_workspace_audience; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_destinations_workspace_audience ON public.audience_destinations USING btree (workspace_id, audience_id);

--
-- Name: ix_audience_destinations_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_destinations_workspace_id ON public.audience_destinations USING btree (workspace_id);

--
-- Name: ix_audience_events_refresh_cursor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_events_refresh_cursor ON public.audience_membership_events USING btree (workspace_id, audience_id, refresh_id, id);

--
-- Name: ix_audience_events_workspace_audience_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_events_workspace_audience_created ON public.audience_membership_events USING btree (workspace_id, audience_id, created_at);

--
-- Name: ix_audience_events_workspace_audience_cursor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_events_workspace_audience_cursor ON public.audience_membership_events USING btree (workspace_id, audience_id, id);

--
-- Name: ix_audience_members_audience_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_members_audience_id ON public.audience_members USING btree (audience_id);

--
-- Name: ix_audience_members_lead_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_members_lead_id ON public.audience_members USING btree (lead_id);

--
-- Name: ix_audience_members_refresh_cursor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_members_refresh_cursor ON public.audience_members USING btree (workspace_id, audience_id, refresh_token, id);

--
-- Name: ix_audience_members_workspace_audience; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_members_workspace_audience ON public.audience_members USING btree (workspace_id, audience_id);

--
-- Name: ix_audience_members_workspace_audience_cursor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_members_workspace_audience_cursor ON public.audience_members USING btree (workspace_id, audience_id, id);

--
-- Name: ix_audience_members_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_members_workspace_id ON public.audience_members USING btree (workspace_id);

--
-- Name: ix_audience_membership_events_audience_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_membership_events_audience_id ON public.audience_membership_events USING btree (audience_id);

--
-- Name: ix_audience_membership_events_lead_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_membership_events_lead_id ON public.audience_membership_events USING btree (lead_id);

--
-- Name: ix_audience_membership_events_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_membership_events_workspace_id ON public.audience_membership_events USING btree (workspace_id);

--
-- Name: ix_audience_schedules_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audience_schedules_due ON public.audience_schedules USING btree (enabled, next_refresh_at);

--
-- Name: ix_audiences_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audiences_workspace_id ON public.audiences USING btree (workspace_id);

--
-- Name: ix_audiences_workspace_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audiences_workspace_updated ON public.audiences USING btree (workspace_id, updated_at);

--
-- Name: ix_auth_pairings_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_auth_pairings_user_id ON public.auth_pairings USING btree (user_id);

--
-- Name: ix_auth_sessions_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_auth_sessions_user_id ON public.auth_sessions USING btree (user_id);

--
-- Name: ix_capres_ws_day; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_capres_ws_day ON public.trigger_cap_reservations USING btree (workspace_id, day_utc, state);

--
-- Name: ix_capres_ws_trig_day; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_capres_ws_trig_day ON public.trigger_cap_reservations USING btree (workspace_id, trigger_id, day_utc, state);

--
-- Name: ix_cell_traces_lead_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_cell_traces_lead_id ON public.cell_traces USING btree (lead_id);

--
-- Name: ix_cell_traces_workbook_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_cell_traces_workbook_id ON public.cell_traces USING btree (workbook_id);

--
-- Name: ix_cell_traces_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_cell_traces_workspace_id ON public.cell_traces USING btree (workspace_id);

--
-- Name: ix_chat_memories_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_chat_memories_user ON public.chat_memories USING btree (user_id);

--
-- Name: ix_collection_job_stages_job; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_collection_job_stages_job ON public.collection_job_stages USING btree (job_id);

--
-- Name: ix_collection_jobs_ws_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_collection_jobs_ws_created ON public.collection_jobs USING btree (workspace_id, created_at DESC);

--
-- Name: ix_collection_jobs_ws_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_collection_jobs_ws_status ON public.collection_jobs USING btree (workspace_id, status);

--
-- Name: ix_company_entities_corroboration_count; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_company_entities_corroboration_count ON public.company_entities USING btree (corroboration_count);

--
-- Name: ix_company_entities_primary_domain; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_company_entities_primary_domain ON public.company_entities USING btree (primary_domain);

--
-- Name: ix_company_identifiers_entity_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_company_identifiers_entity_id ON public.company_identifiers USING btree (entity_id);

--
-- Name: ix_company_identifiers_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_company_identifiers_workspace_id ON public.company_identifiers USING btree (workspace_id);

--
-- Name: ix_connector_runs_connector; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_connector_runs_connector ON public.connector_runs USING btree (connector);

--
-- Name: ix_connector_runs_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_connector_runs_status ON public.connector_runs USING btree (status);

--
-- Name: ix_connector_runs_workbook_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_connector_runs_workbook_id ON public.connector_runs USING btree (workbook_id);

--
-- Name: ix_connector_runs_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_connector_runs_workspace_id ON public.connector_runs USING btree (workspace_id);

--
-- Name: ix_connector_runs_ws_workbook_cursor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_connector_runs_ws_workbook_cursor ON public.connector_runs USING btree (workspace_id, workbook_id, created_at, id);

--
-- Name: ix_credit_ledger_entries_run_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_credit_ledger_entries_run_id ON public.credit_ledger_entries USING btree (run_id);

--
-- Name: ix_credit_ledger_entries_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_credit_ledger_entries_workspace_id ON public.credit_ledger_entries USING btree (workspace_id);

--
-- Name: ix_destination_deliveries_destination_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_deliveries_destination_id ON public.destination_deliveries USING btree (destination_id);

--
-- Name: ix_destination_deliveries_lead_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_deliveries_lead_id ON public.destination_deliveries USING btree (lead_id);

--
-- Name: ix_destination_deliveries_run_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_deliveries_run_id ON public.destination_deliveries USING btree (run_id);

--
-- Name: ix_destination_deliveries_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_deliveries_workspace_id ON public.destination_deliveries USING btree (workspace_id);

--
-- Name: ix_destination_deliveries_workspace_run; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_deliveries_workspace_run ON public.destination_deliveries USING btree (workspace_id, run_id);

--
-- Name: ix_destination_inbound_receipts_destination_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_inbound_receipts_destination_id ON public.destination_inbound_receipts USING btree (destination_id);

--
-- Name: ix_destination_inbound_receipts_lead_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_inbound_receipts_lead_id ON public.destination_inbound_receipts USING btree (lead_id);

--
-- Name: ix_destination_inbound_receipts_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_inbound_receipts_workspace_id ON public.destination_inbound_receipts USING btree (workspace_id);

--
-- Name: ix_destination_inbound_token_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ix_destination_inbound_token_hash ON public.destination_inbound_tokens USING btree (token_hash);

--
-- Name: ix_destination_inbound_tokens_destination_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_inbound_tokens_destination_id ON public.destination_inbound_tokens USING btree (destination_id);

--
-- Name: ix_destination_inbound_tokens_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_inbound_tokens_workspace_id ON public.destination_inbound_tokens USING btree (workspace_id);

--
-- Name: ix_destination_inbound_ws_destination_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_inbound_ws_destination_created ON public.destination_inbound_receipts USING btree (workspace_id, destination_id, created_at);

--
-- Name: ix_destination_inbound_ws_destination_cursor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_inbound_ws_destination_cursor ON public.destination_inbound_receipts USING btree (workspace_id, destination_id, created_at, id);

--
-- Name: ix_destination_runs_destination_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_runs_destination_id ON public.destination_runs USING btree (destination_id);

--
-- Name: ix_destination_runs_workspace_destination_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_runs_workspace_destination_created ON public.destination_runs USING btree (workspace_id, destination_id, created_at);

--
-- Name: ix_destination_runs_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_runs_workspace_id ON public.destination_runs USING btree (workspace_id);

--
-- Name: ix_destination_runs_ws_destination_cursor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_destination_runs_ws_destination_cursor ON public.destination_runs USING btree (workspace_id, destination_id, created_at, id);

--
-- Name: ix_email_data_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_email_data_id ON public.email_data USING btree (id);

--
-- Name: ix_email_verify_cache_expires; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_email_verify_cache_expires ON public.email_verify_cache USING btree (expires_at);

--
-- Name: ix_enrichment_cache_expires; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_enrichment_cache_expires ON public.enrichment_cache USING btree (expires_at);

--
-- Name: ix_enroll_ws_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_enroll_ws_due ON public.outreach_enrollments USING btree (workspace_id, status, next_send_at);

--
-- Name: ix_enroll_ws_seq_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_enroll_ws_seq_status ON public.outreach_enrollments USING btree (workspace_id, sequence_id, status);

--
-- Name: ix_entity_blocking_key_entity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_entity_blocking_key_entity ON public.entity_blocking_keys USING btree (key, entity_id);

--
-- Name: ix_entity_blocking_keys_entity_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_entity_blocking_keys_entity_id ON public.entity_blocking_keys USING btree (entity_id);

--
-- Name: ix_entity_blocking_keys_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_entity_blocking_keys_key ON public.entity_blocking_keys USING btree (key);

--
-- Name: ix_entity_blocking_keys_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_entity_blocking_keys_workspace_id ON public.entity_blocking_keys USING btree (workspace_id);

--
-- Name: ix_entity_merge_log_kept_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_entity_merge_log_kept_id ON public.entity_merge_log USING btree (kept_id);

--
-- Name: ix_entity_merge_log_merged_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_entity_merge_log_merged_id ON public.entity_merge_log USING btree (merged_id);

--
-- Name: ix_entity_merge_log_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_entity_merge_log_workspace_id ON public.entity_merge_log USING btree (workspace_id);

--
-- Name: ix_entity_review_pairs_entity_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_entity_review_pairs_entity_id ON public.entity_review_pairs USING btree (entity_id);

--
-- Name: ix_entity_review_pairs_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_entity_review_pairs_status ON public.entity_review_pairs USING btree (status);

--
-- Name: ix_entity_review_pairs_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_entity_review_pairs_workspace_id ON public.entity_review_pairs USING btree (workspace_id);

--
-- Name: ix_governance_audit_events_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_governance_audit_events_workspace_id ON public.governance_audit_events USING btree (workspace_id);

--
-- Name: ix_governance_audit_request; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_governance_audit_request ON public.governance_audit_events USING btree (request_id);

--
-- Name: ix_governance_audit_ws_actor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_governance_audit_ws_actor ON public.governance_audit_events USING btree (workspace_id, actor_user_id);

--
-- Name: ix_governance_audit_ws_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_governance_audit_ws_created ON public.governance_audit_events USING btree (workspace_id, created_at);

--
-- Name: ix_governance_audit_ws_cursor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_governance_audit_ws_cursor ON public.governance_audit_events USING btree (workspace_id, created_at, id);

--
-- Name: ix_inbound_sched_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_inbound_sched_due ON public.outreach_inbound_schedules USING btree (enabled, next_poll_at);

--
-- Name: ix_inbound_ws_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_inbound_ws_created ON public.outreach_inbound_messages USING btree (workspace_id, created_at);

--
-- Name: ix_jobs_claim; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_jobs_claim ON public.jobs USING btree (executor, status, priority DESC, next_run_at) WHERE ((status)::text = 'pending'::text);

--
-- Name: ix_jobs_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_jobs_id ON public.jobs USING btree (id);

--
-- Name: ix_jobs_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_jobs_status ON public.jobs USING btree (status);

--
-- Name: ix_jobs_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_jobs_type ON public.jobs USING btree (type);

--
-- Name: ix_jobs_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_jobs_workspace_id ON public.jobs USING btree (workspace_id);

--
-- Name: ix_leads_collection_job_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_leads_collection_job_id ON public.leads USING btree (collection_job_id);

--
-- Name: ix_leads_search_tsv; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_leads_search_tsv ON public.leads USING gin (search_tsv);

--
-- Name: ix_leads_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_leads_workspace_id ON public.leads USING btree (workspace_id);

--
-- Name: ix_leads_ws_collection_job; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_leads_ws_collection_job ON public.leads USING btree (workspace_id, collection_job_id);

--
-- Name: ix_leads_ws_score; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_leads_ws_score ON public.leads USING btree (workspace_id, score);

--
-- Name: ix_leads_ws_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_leads_ws_source ON public.leads USING btree (workspace_id, source);

--
-- Name: ix_leads_ws_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_leads_ws_status ON public.leads USING btree (workspace_id, status);

--
-- Name: ix_ledger_workspace_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_ledger_workspace_created ON public.credit_ledger_entries USING btree (workspace_id, created_at);

--
-- Name: ix_links_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_links_id ON public.links USING btree (id);

--
-- Name: ix_links_url; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ix_links_url ON public.links USING btree (url);

--
-- Name: ix_llm_usage_daily_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_llm_usage_daily_workspace_id ON public.llm_usage_daily USING btree (workspace_id);

--
-- Name: ix_llm_usage_ws_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_llm_usage_ws_date ON public.llm_usage_daily USING btree (workspace_id, date);

--
-- Name: ix_mcp_audit_log_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_mcp_audit_log_workspace_id ON public.mcp_audit_log USING btree (workspace_id);

--
-- Name: ix_mcp_audit_log_ws_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_mcp_audit_log_ws_created ON public.mcp_audit_log USING btree (workspace_id, created_at);

--
-- Name: ix_mcp_tokens_token_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ix_mcp_tokens_token_hash ON public.mcp_tokens USING btree (token_hash);

--
-- Name: ix_mcp_tokens_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_mcp_tokens_user_id ON public.mcp_tokens USING btree (user_id);

--
-- Name: ix_mcp_tokens_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_mcp_tokens_workspace_id ON public.mcp_tokens USING btree (workspace_id);

--
-- Name: ix_outreach_draft_ws_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_outreach_draft_ws_created ON public.outreach_drafts USING btree (workspace_id, created_at);

--
-- Name: ix_outreach_draft_ws_person; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_outreach_draft_ws_person ON public.outreach_drafts USING btree (workspace_id, person_id);

--
-- Name: ix_outreach_sched_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_outreach_sched_due ON public.outreach_schedules USING btree (enabled, next_tick_at);

--
-- Name: ix_outreach_sends_message_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_outreach_sends_message_id ON public.outreach_sends USING btree (message_id);

--
-- Name: ix_outreach_seq_ws; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_outreach_seq_ws ON public.outreach_sequences USING btree (workspace_id);

--
-- Name: ix_outreach_seq_ws_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_outreach_seq_ws_status ON public.outreach_sequences USING btree (workspace_id, status);

--
-- Name: ix_person_employments_company_entity_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_person_employments_company_entity_id ON public.person_employments USING btree (company_entity_id);

--
-- Name: ix_person_employments_person_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_person_employments_person_id ON public.person_employments USING btree (person_id);

--
-- Name: ix_person_employments_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_person_employments_workspace_id ON public.person_employments USING btree (workspace_id);

--
-- Name: ix_person_entities_company_entity_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_person_entities_company_entity_id ON public.person_entities USING btree (company_entity_id);

--
-- Name: ix_person_entities_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_person_entities_workspace_id ON public.person_entities USING btree (workspace_id);

--
-- Name: ix_person_identifiers_person_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_person_identifiers_person_id ON public.person_identifiers USING btree (person_id);

--
-- Name: ix_person_identifiers_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_person_identifiers_workspace_id ON public.person_identifiers USING btree (workspace_id);

--
-- Name: ix_person_intel_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_person_intel_id ON public.person_intel USING btree (id);

--
-- Name: ix_person_intel_linkedin_url; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_person_intel_linkedin_url ON public.person_intel USING btree (linkedin_url);

--
-- Name: ix_person_intel_username; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_person_intel_username ON public.person_intel USING btree (username);

--
-- Name: ix_playbook_results_lead_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_playbook_results_lead_id ON public.playbook_results USING btree (lead_id);

--
-- Name: ix_playbook_results_run_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_playbook_results_run_id ON public.playbook_results USING btree (run_id);

--
-- Name: ix_playbook_results_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_playbook_results_workspace_id ON public.playbook_results USING btree (workspace_id);

--
-- Name: ix_playbook_results_ws_run_cursor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_playbook_results_ws_run_cursor ON public.playbook_results USING btree (workspace_id, run_id, id);

--
-- Name: ix_playbook_runs_audience_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_playbook_runs_audience_id ON public.playbook_runs USING btree (audience_id);

--
-- Name: ix_playbook_runs_playbook_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_playbook_runs_playbook_id ON public.playbook_runs USING btree (playbook_id);

--
-- Name: ix_playbook_runs_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_playbook_runs_workspace_id ON public.playbook_runs USING btree (workspace_id);

--
-- Name: ix_playbook_runs_ws_playbook_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_playbook_runs_ws_playbook_created ON public.playbook_runs USING btree (workspace_id, playbook_id, created_at);

--
-- Name: ix_playbook_runs_ws_playbook_cursor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_playbook_runs_ws_playbook_cursor ON public.playbook_runs USING btree (workspace_id, playbook_id, created_at, id);

--
-- Name: ix_playbook_schedules_due_cursor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_playbook_schedules_due_cursor ON public.playbook_schedules USING btree (enabled, next_run_at, playbook_id);

--
-- Name: ix_playbook_schedules_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_playbook_schedules_workspace_id ON public.playbook_schedules USING btree (workspace_id);

--
-- Name: ix_provider_stats_field; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_provider_stats_field ON public.provider_stats USING btree (field);

--
-- Name: ix_provider_stats_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_provider_stats_provider ON public.provider_stats USING btree (provider);

--
-- Name: ix_research_playbooks_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_research_playbooks_workspace_id ON public.research_playbooks USING btree (workspace_id);

--
-- Name: ix_retention_runs_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_retention_runs_workspace_id ON public.retention_runs USING btree (workspace_id);

--
-- Name: ix_retention_runs_ws_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_retention_runs_ws_created ON public.retention_runs USING btree (workspace_id, created_at);

--
-- Name: ix_retention_runs_ws_cursor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_retention_runs_ws_cursor ON public.retention_runs USING btree (workspace_id, created_at, id);

--
-- Name: ix_scheduled_triggers_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_scheduled_triggers_due ON public.scheduled_triggers USING btree (enabled, next_run_at);

--
-- Name: ix_scrape_history_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_scrape_history_id ON public.scrape_history USING btree (id);

--
-- Name: ix_scrape_history_url; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_scrape_history_url ON public.scrape_history USING btree (url);

--
-- Name: ix_send_ws_msgid; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_send_ws_msgid ON public.outreach_sends USING btree (workspace_id, message_id);

--
-- Name: ix_send_ws_sent_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_send_ws_sent_at ON public.outreach_sends USING btree (workspace_id, sent_at);

--
-- Name: ix_send_ws_seq_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_send_ws_seq_created ON public.outreach_sends USING btree (workspace_id, sequence_id, created_at);

--
-- Name: ix_send_ws_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_send_ws_status ON public.outreach_sends USING btree (workspace_id, status);

--
-- Name: ix_signals_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_signals_workspace_id ON public.signals USING btree (workspace_id);

--
-- Name: ix_signals_ws_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_signals_ws_created ON public.signals USING btree (workspace_id, created_at);

--
-- Name: ix_signals_ws_created_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_signals_ws_created_id ON public.signals USING btree (workspace_id, created_at, id);

--
-- Name: ix_signals_ws_lead; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_signals_ws_lead ON public.signals USING btree (workspace_id, lead_id);

--
-- Name: ix_signals_ws_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_signals_ws_type ON public.signals USING btree (workspace_id, signal_type);

--
-- Name: ix_source_stats_region; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_source_stats_region ON public.source_stats USING btree (region);

--
-- Name: ix_source_stats_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_source_stats_source ON public.source_stats USING btree (source);

--
-- Name: ix_suppress_ws_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_suppress_ws_email ON public.outreach_suppressions USING btree (workspace_id, email);

--
-- Name: ix_tar_ws_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_tar_ws_created ON public.trigger_action_results USING btree (workspace_id, created_at);

--
-- Name: ix_tar_ws_trigger_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_tar_ws_trigger_created ON public.trigger_action_results USING btree (workspace_id, trigger_id, created_at);

--
-- Name: ix_trigger_runs_ws; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_trigger_runs_ws ON public.trigger_runs USING btree (workspace_id);

--
-- Name: ix_trigger_runs_ws_trigger_started; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_trigger_runs_ws_trigger_started ON public.trigger_runs USING btree (workspace_id, trigger_id, started_at);

--
-- Name: ix_triggers_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_triggers_workspace_id ON public.triggers USING btree (workspace_id);

--
-- Name: ix_triggers_ws_enabled; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_triggers_ws_enabled ON public.triggers USING btree (workspace_id, enabled);

--
-- Name: ix_triggers_ws_next_run; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_triggers_ws_next_run ON public.triggers USING btree (workspace_id, trigger_type, next_run_at);

--
-- Name: ix_triggers_ws_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_triggers_ws_type ON public.triggers USING btree (workspace_id, trigger_type);

--
-- Name: ix_users_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_users_id ON public.users USING btree (id);

--
-- Name: ix_users_username; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ix_users_username ON public.users USING btree (username);

--
-- Name: ix_watch_sched_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_watch_sched_due ON public.watch_schedules USING btree (enabled, next_poll_at);

--
-- Name: ix_watch_ws_created_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_watch_ws_created_id ON public.watch_subscriptions USING btree (workspace_id, created_at, id);

--
-- Name: ix_watch_ws_enabled; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_watch_ws_enabled ON public.watch_subscriptions USING btree (workspace_id, enabled);

--
-- Name: ix_watch_ws_kind; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_watch_ws_kind ON public.watch_subscriptions USING btree (workspace_id, kind);

--
-- Name: ix_workbook_activity_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_activity_created_at ON public.workbook_activity USING btree (created_at);

--
-- Name: ix_workbook_activity_workbook_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_activity_workbook_id ON public.workbook_activity USING btree (workbook_id);

--
-- Name: ix_workbook_activity_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_activity_workspace_id ON public.workbook_activity USING btree (workspace_id);

--
-- Name: ix_workbook_enrichments_lead_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_enrichments_lead_id ON public.workbook_enrichments USING btree (lead_id);

--
-- Name: ix_workbook_enrichments_workbook_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_enrichments_workbook_id ON public.workbook_enrichments USING btree (workbook_id);

--
-- Name: ix_workbook_enrichments_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_enrichments_workspace_id ON public.workbook_enrichments USING btree (workspace_id);

--
-- Name: ix_workbook_ingest_idem_workbook_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_ingest_idem_workbook_id ON public.workbook_ingest_idempotency USING btree (workbook_id);

--
-- Name: ix_workbook_ingest_idem_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_ingest_idem_workspace_id ON public.workbook_ingest_idempotency USING btree (workspace_id);

--
-- Name: ix_workbook_ingest_tokens_token_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ix_workbook_ingest_tokens_token_hash ON public.workbook_ingest_tokens USING btree (token_hash);

--
-- Name: ix_workbook_ingest_tokens_workbook_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_ingest_tokens_workbook_id ON public.workbook_ingest_tokens USING btree (workbook_id);

--
-- Name: ix_workbook_ingest_tokens_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_ingest_tokens_workspace_id ON public.workbook_ingest_tokens USING btree (workspace_id);

--
-- Name: ix_workbook_rows_canonical_entity_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_canonical_entity_id ON public.workbook_rows USING btree (canonical_entity_id);

--
-- Name: ix_workbook_rows_data_trgm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_data_trgm ON public.workbook_rows USING gin (lower((data)::text) public.gin_trgm_ops);

--
-- Name: ix_workbook_rows_enrichments_trgm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_enrichments_trgm ON public.workbook_rows USING gin (lower((enrichments)::text) public.gin_trgm_ops);

--
-- Name: ix_workbook_rows_lead_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_lead_id ON public.workbook_rows USING btree (lead_id);

--
-- Name: ix_workbook_rows_sort_city; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_sort_city ON public.workbook_rows USING btree (workbook_id, COALESCE((data ->> 'city'::text), ''::text), "position", id);

--
-- Name: ix_workbook_rows_sort_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_sort_company ON public.workbook_rows USING btree (workbook_id, COALESCE((data ->> 'company'::text), ''::text), "position", id);

--
-- Name: ix_workbook_rows_sort_company_size; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_sort_company_size ON public.workbook_rows USING btree (workbook_id, COALESCE((data ->> 'company_size'::text), ''::text), "position", id);

--
-- Name: ix_workbook_rows_sort_contact_person; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_sort_contact_person ON public.workbook_rows USING btree (workbook_id, COALESCE((data ->> 'contact_person'::text), ''::text), "position", id);

--
-- Name: ix_workbook_rows_sort_contact_title; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_sort_contact_title ON public.workbook_rows USING btree (workbook_id, COALESCE((data ->> 'contact_title'::text), ''::text), "position", id);

--
-- Name: ix_workbook_rows_sort_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_sort_email ON public.workbook_rows USING btree (workbook_id, COALESCE((data ->> 'email'::text), ''::text), "position", id);

--
-- Name: ix_workbook_rows_sort_score; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_sort_score ON public.workbook_rows USING btree (workbook_id, COALESCE((data ->> 'score'::text), ''::text), "position", id);

--
-- Name: ix_workbook_rows_sort_score_tier; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_sort_score_tier ON public.workbook_rows USING btree (workbook_id, COALESCE((data ->> 'score_tier'::text), ''::text), "position", id);

--
-- Name: ix_workbook_rows_sort_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_sort_source ON public.workbook_rows USING btree (workbook_id, COALESCE((data ->> 'source'::text), ''::text), "position", id);

--
-- Name: ix_workbook_rows_sort_state; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_sort_state ON public.workbook_rows USING btree (workbook_id, COALESCE((data ->> 'state'::text), ''::text), "position", id);

--
-- Name: ix_workbook_rows_sort_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_sort_status ON public.workbook_rows USING btree (workbook_id, COALESCE((data ->> 'status'::text), ''::text), "position", id);

--
-- Name: ix_workbook_rows_sort_website; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_sort_website ON public.workbook_rows USING btree (workbook_id, COALESCE((data ->> 'website'::text), ''::text), "position", id);

--
-- Name: ix_workbook_rows_source_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_source_provider ON public.workbook_rows USING btree (source_provider);

--
-- Name: ix_workbook_rows_workbook_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_workbook_id ON public.workbook_rows USING btree (workbook_id);

--
-- Name: ix_workbook_rows_workbook_position_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_workbook_position_id ON public.workbook_rows USING btree (workbook_id, "position", id);

--
-- Name: ix_workbook_rows_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_rows_workspace_id ON public.workbook_rows USING btree (workspace_id);

--
-- Name: ix_workbook_spend_exposure; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_spend_exposure ON public.workbook_spend_attempts USING btree (workspace_id, workbook_id, status);

--
-- Name: ix_workbook_views_workbook_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_views_workbook_id ON public.workbook_views USING btree (workbook_id);

--
-- Name: ix_workbook_views_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbook_views_workspace_id ON public.workbook_views USING btree (workspace_id);

--
-- Name: ix_workbooks_workspace_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_workbooks_workspace_id ON public.workbooks USING btree (workspace_id);

--
-- Name: outreach_person_enrollment; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX outreach_person_enrollment ON public.outreach_enrollments USING btree (workspace_id, sequence_id, person_entity_id) WHERE ((lead_id IS NULL) AND (person_entity_id IS NOT NULL));

--
-- Name: playbook_record_subject; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX playbook_record_subject ON public.playbook_results USING btree (workspace_id, run_id, subject_key);

--
-- Name: push_devices_workspace_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX push_devices_workspace_user ON public.push_devices USING btree (workspace_id, user_id);

--
-- Name: record_company_name_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX record_company_name_lookup ON public.company_entities USING btree (workspace_id, record_name_key);

--
-- Name: record_external_subject; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX record_external_subject ON public.record_external_identities USING btree (workspace_id, record_type, record_id);

--
-- Name: record_observations_subject; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX record_observations_subject ON public.record_observations USING btree (workspace_id, record_type, record_id, id DESC);

--
-- Name: uq_auth_pairings_claim_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_auth_pairings_claim_hash ON public.auth_pairings USING btree (claim_hash) WHERE (claim_hash IS NOT NULL);

--
-- Name: uq_auth_pairings_code_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_auth_pairings_code_hash ON public.auth_pairings USING btree (code_hash);

--
-- Name: uq_auth_sessions_legacy_token_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_auth_sessions_legacy_token_hash ON public.auth_sessions USING btree (legacy_token_hash) WHERE (legacy_token_hash IS NOT NULL);

--
-- Name: uq_connector_runs_active; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_connector_runs_active ON public.connector_runs USING btree (workbook_id, connector) WHERE ((status)::text = ANY (ARRAY[('pending'::character varying)::text, ('running'::character varying)::text, ('retrying'::character varying)::text]));

--
-- Name: uq_jobs_fire_key_active; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_jobs_fire_key_active ON public.jobs USING btree (fire_key) WHERE ((status)::text = ANY (ARRAY[('pending'::character varying)::text, ('processing'::character varying)::text]));

--
-- Name: uq_leads_ws_company_city; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_leads_ws_company_city ON public.leads USING btree (workspace_id, company, city) WHERE (person_entity_id IS NULL);

--
-- Name: uq_leads_ws_person; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_leads_ws_person ON public.leads USING btree (workspace_id, company, city, person_entity_id) WHERE (person_entity_id IS NOT NULL);

--
-- Name: workspace_memory_active_title; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workspace_memory_active_title ON public.workspace_memory USING btree (workspace_id, kind, lower(title)) WHERE (archived_at IS NULL);

--
-- Name: workspace_memory_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workspace_memory_recent ON public.workspace_memory USING btree (workspace_id, updated_at DESC) WHERE (archived_at IS NULL);

--
-- Name: workbook_enrichments a_cell_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER a_cell_record_scope AFTER INSERT OR UPDATE ON public.workbook_enrichments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: audience_members a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.audience_members FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: audience_membership_events a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.audience_membership_events FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: company_entities a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.company_entities FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: destination_deliveries a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.destination_deliveries FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: destination_inbound_receipts a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.destination_inbound_receipts FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: leads a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.leads FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: outreach_enrollments a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.outreach_enrollments FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: outreach_sends a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.outreach_sends FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: person_employments a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.person_employments FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: person_entities a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.person_entities FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: playbook_results a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.playbook_results FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: signals a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.signals FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: watch_subscriptions a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.watch_subscriptions FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: workbook_enrichments a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.workbook_enrichments FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: workbook_rows a_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER a_record_scope BEFORE INSERT OR UPDATE ON public.workbook_rows FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_enter();

--
-- Name: leads leads_search_tsv_update; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER leads_search_tsv_update BEFORE INSERT OR UPDATE ON public.leads FOR EACH ROW EXECUTE FUNCTION public.leads_search_tsv_trigger();

--
-- Name: workbook_enrichments record_cell_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER record_cell_write AFTER INSERT OR UPDATE ON public.workbook_enrichments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_cell_write();

--
-- Name: company_entities record_graph_observation; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_graph_observation AFTER INSERT OR UPDATE ON public.company_entities FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_graph_observation();

--
-- Name: company_entities record_identity_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_identity_delete AFTER DELETE ON public.company_entities FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_identity_delete();

--
-- Name: person_entities record_identity_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_identity_delete AFTER DELETE ON public.person_entities FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_identity_delete();

--
-- Name: leads record_lead_link; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_lead_link AFTER INSERT OR UPDATE ON public.leads FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_lead_link();

--
-- Name: leads record_lead_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_lead_write BEFORE INSERT OR UPDATE ON public.leads FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_lead_write();

--
-- Name: audience_members record_subject_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_subject_write BEFORE INSERT OR UPDATE ON public.audience_members FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_subject_write();

--
-- Name: audience_membership_events record_subject_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_subject_write BEFORE INSERT OR UPDATE ON public.audience_membership_events FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_subject_write();

--
-- Name: destination_deliveries record_subject_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_subject_write BEFORE INSERT OR UPDATE ON public.destination_deliveries FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_subject_write();

--
-- Name: destination_inbound_receipts record_subject_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_subject_write BEFORE INSERT OR UPDATE ON public.destination_inbound_receipts FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_subject_write();

--
-- Name: outreach_enrollments record_subject_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_subject_write BEFORE INSERT OR UPDATE ON public.outreach_enrollments FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_subject_write();

--
-- Name: outreach_sends record_subject_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_subject_write BEFORE INSERT OR UPDATE ON public.outreach_sends FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_subject_write();

--
-- Name: playbook_results record_subject_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_subject_write BEFORE INSERT OR UPDATE ON public.playbook_results FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_subject_write();

--
-- Name: signals record_subject_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_subject_write BEFORE INSERT OR UPDATE ON public.signals FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_subject_write();

--
-- Name: watch_subscriptions record_subject_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_subject_write BEFORE INSERT OR UPDATE ON public.watch_subscriptions FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_subject_write();

--
-- Name: workbook_rows record_workbook_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER record_workbook_write BEFORE INSERT OR UPDATE ON public.workbook_rows FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_workbook_write();

--
-- Name: workbook_enrichments zz_cell_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER zz_cell_record_scope AFTER INSERT OR UPDATE ON public.workbook_enrichments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: audience_members zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.audience_members FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: audience_membership_events zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.audience_membership_events FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: company_entities zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.company_entities FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: destination_deliveries zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.destination_deliveries FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: destination_inbound_receipts zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.destination_inbound_receipts FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: leads zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.leads FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: outreach_enrollments zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.outreach_enrollments FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: outreach_sends zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.outreach_sends FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: person_employments zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.person_employments FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: person_entities zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.person_entities FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: playbook_results zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.playbook_results FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: signals zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.signals FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: watch_subscriptions zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.watch_subscriptions FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: workbook_enrichments zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.workbook_enrichments FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: workbook_rows zz_record_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_record_scope AFTER INSERT OR UPDATE ON public.workbook_rows FOR EACH ROW EXECUTE FUNCTION public.opengtm_record_scope_exit();

--
-- Name: audience_destinations audience_destinations_audience_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_destinations
    ADD CONSTRAINT audience_destinations_audience_id_fkey FOREIGN KEY (audience_id) REFERENCES public.audiences(id) ON DELETE CASCADE;

--
-- Name: audience_members audience_members_audience_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_members
    ADD CONSTRAINT audience_members_audience_id_fkey FOREIGN KEY (audience_id) REFERENCES public.audiences(id) ON DELETE CASCADE;

--
-- Name: audience_members audience_members_company_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_members
    ADD CONSTRAINT audience_members_company_entity_id_fkey FOREIGN KEY (company_entity_id) REFERENCES public.company_entities(id);

--
-- Name: audience_members audience_members_person_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_members
    ADD CONSTRAINT audience_members_person_entity_id_fkey FOREIGN KEY (person_entity_id) REFERENCES public.person_entities(id);

--
-- Name: audience_membership_events audience_membership_events_audience_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_membership_events
    ADD CONSTRAINT audience_membership_events_audience_id_fkey FOREIGN KEY (audience_id) REFERENCES public.audiences(id) ON DELETE CASCADE;

--
-- Name: audience_membership_events audience_membership_events_company_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_membership_events
    ADD CONSTRAINT audience_membership_events_company_entity_id_fkey FOREIGN KEY (company_entity_id) REFERENCES public.company_entities(id);

--
-- Name: audience_membership_events audience_membership_events_person_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audience_membership_events
    ADD CONSTRAINT audience_membership_events_person_entity_id_fkey FOREIGN KEY (person_entity_id) REFERENCES public.person_entities(id);

--
-- Name: auth_pairings auth_pairings_created_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_pairings
    ADD CONSTRAINT auth_pairings_created_session_id_fkey FOREIGN KEY (created_session_id) REFERENCES public.auth_sessions(id) ON DELETE CASCADE;

--
-- Name: auth_pairings auth_pairings_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_pairings
    ADD CONSTRAINT auth_pairings_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.auth_sessions(id) ON DELETE SET NULL;

--
-- Name: auth_pairings auth_pairings_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_pairings
    ADD CONSTRAINT auth_pairings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: auth_pairings auth_pairings_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_pairings
    ADD CONSTRAINT auth_pairings_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;

--
-- Name: auth_sessions auth_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: auth_sessions auth_sessions_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;

--
-- Name: chat_messages chat_messages_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.chat_conversations(id) ON DELETE CASCADE;

--
-- Name: collection_job_stages collection_job_stages_job_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.collection_job_stages
    ADD CONSTRAINT collection_job_stages_job_id_fkey FOREIGN KEY (job_id) REFERENCES public.collection_jobs(id) ON DELETE CASCADE;

--
-- Name: company_identifiers company_identifiers_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.company_identifiers
    ADD CONSTRAINT company_identifiers_entity_id_fkey FOREIGN KEY (entity_id) REFERENCES public.company_entities(id) ON DELETE CASCADE;

--
-- Name: connector_runs connector_runs_workbook_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.connector_runs
    ADD CONSTRAINT connector_runs_workbook_id_fkey FOREIGN KEY (workbook_id) REFERENCES public.workbooks(id) ON DELETE CASCADE;

--
-- Name: destination_deliveries destination_deliveries_company_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.destination_deliveries
    ADD CONSTRAINT destination_deliveries_company_entity_id_fkey FOREIGN KEY (company_entity_id) REFERENCES public.company_entities(id);

--
-- Name: destination_deliveries destination_deliveries_destination_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.destination_deliveries
    ADD CONSTRAINT destination_deliveries_destination_id_fkey FOREIGN KEY (destination_id) REFERENCES public.audience_destinations(id) ON DELETE CASCADE;

--
-- Name: destination_deliveries destination_deliveries_person_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.destination_deliveries
    ADD CONSTRAINT destination_deliveries_person_entity_id_fkey FOREIGN KEY (person_entity_id) REFERENCES public.person_entities(id);

--
-- Name: destination_deliveries destination_deliveries_run_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.destination_deliveries
    ADD CONSTRAINT destination_deliveries_run_id_fkey FOREIGN KEY (run_id) REFERENCES public.destination_runs(id) ON DELETE CASCADE;

--
-- Name: destination_inbound_receipts destination_inbound_receipts_company_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.destination_inbound_receipts
    ADD CONSTRAINT destination_inbound_receipts_company_entity_id_fkey FOREIGN KEY (company_entity_id) REFERENCES public.company_entities(id);

--
-- Name: destination_inbound_receipts destination_inbound_receipts_person_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.destination_inbound_receipts
    ADD CONSTRAINT destination_inbound_receipts_person_entity_id_fkey FOREIGN KEY (person_entity_id) REFERENCES public.person_entities(id);

--
-- Name: destination_runs destination_runs_destination_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.destination_runs
    ADD CONSTRAINT destination_runs_destination_id_fkey FOREIGN KEY (destination_id) REFERENCES public.audience_destinations(id) ON DELETE CASCADE;

--
-- Name: entity_blocking_keys entity_blocking_keys_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entity_blocking_keys
    ADD CONSTRAINT entity_blocking_keys_entity_id_fkey FOREIGN KEY (entity_id) REFERENCES public.company_entities(id) ON DELETE CASCADE;

--
-- Name: research_playbooks fk_research_playbooks_schedule_audience; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.research_playbooks
    ADD CONSTRAINT fk_research_playbooks_schedule_audience FOREIGN KEY (schedule_audience_id) REFERENCES public.audiences(id) ON DELETE SET NULL;

--
-- Name: leads leads_company_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_company_entity_id_fkey FOREIGN KEY (company_entity_id) REFERENCES public.company_entities(id);

--
-- Name: leads leads_employment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_employment_id_fkey FOREIGN KEY (employment_id) REFERENCES public.person_employments(id);

--
-- Name: leads leads_person_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_person_entity_id_fkey FOREIGN KEY (person_entity_id) REFERENCES public.person_entities(id);

--
-- Name: legacy_record_links legacy_record_links_company_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.legacy_record_links
    ADD CONSTRAINT legacy_record_links_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.company_entities(id);

--
-- Name: legacy_record_links legacy_record_links_employment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.legacy_record_links
    ADD CONSTRAINT legacy_record_links_employment_id_fkey FOREIGN KEY (employment_id) REFERENCES public.person_employments(id) ON DELETE SET NULL;

--
-- Name: legacy_record_links legacy_record_links_lead_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.legacy_record_links
    ADD CONSTRAINT legacy_record_links_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads(id) ON DELETE CASCADE;

--
-- Name: legacy_record_links legacy_record_links_person_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.legacy_record_links
    ADD CONSTRAINT legacy_record_links_person_id_fkey FOREIGN KEY (person_id) REFERENCES public.person_entities(id);

--
-- Name: outreach_enrollments outreach_enrollments_company_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_enrollments
    ADD CONSTRAINT outreach_enrollments_company_entity_id_fkey FOREIGN KEY (company_entity_id) REFERENCES public.company_entities(id);

--
-- Name: outreach_enrollments outreach_enrollments_person_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_enrollments
    ADD CONSTRAINT outreach_enrollments_person_entity_id_fkey FOREIGN KEY (person_entity_id) REFERENCES public.person_entities(id);

--
-- Name: outreach_sends outreach_sends_company_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_sends
    ADD CONSTRAINT outreach_sends_company_entity_id_fkey FOREIGN KEY (company_entity_id) REFERENCES public.company_entities(id);

--
-- Name: outreach_sends outreach_sends_person_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_sends
    ADD CONSTRAINT outreach_sends_person_entity_id_fkey FOREIGN KEY (person_entity_id) REFERENCES public.person_entities(id);

--
-- Name: person_employments person_employments_company_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_employments
    ADD CONSTRAINT person_employments_company_entity_id_fkey FOREIGN KEY (company_entity_id) REFERENCES public.company_entities(id) ON DELETE SET NULL;

--
-- Name: person_employments person_employments_person_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_employments
    ADD CONSTRAINT person_employments_person_id_fkey FOREIGN KEY (person_id) REFERENCES public.person_entities(id) ON DELETE CASCADE;

--
-- Name: person_entities person_entities_company_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_entities
    ADD CONSTRAINT person_entities_company_entity_id_fkey FOREIGN KEY (company_entity_id) REFERENCES public.company_entities(id);

--
-- Name: person_identifiers person_identifiers_person_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_identifiers
    ADD CONSTRAINT person_identifiers_person_id_fkey FOREIGN KEY (person_id) REFERENCES public.person_entities(id) ON DELETE CASCADE;

--
-- Name: playbook_results playbook_results_company_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.playbook_results
    ADD CONSTRAINT playbook_results_company_entity_id_fkey FOREIGN KEY (company_entity_id) REFERENCES public.company_entities(id);

--
-- Name: playbook_results playbook_results_person_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.playbook_results
    ADD CONSTRAINT playbook_results_person_entity_id_fkey FOREIGN KEY (person_entity_id) REFERENCES public.person_entities(id);

--
-- Name: playbook_results playbook_results_run_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.playbook_results
    ADD CONSTRAINT playbook_results_run_id_fkey FOREIGN KEY (run_id) REFERENCES public.playbook_runs(id) ON DELETE CASCADE;

--
-- Name: playbook_runs playbook_runs_audience_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.playbook_runs
    ADD CONSTRAINT playbook_runs_audience_id_fkey FOREIGN KEY (audience_id) REFERENCES public.audiences(id) ON DELETE CASCADE;

--
-- Name: playbook_runs playbook_runs_playbook_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.playbook_runs
    ADD CONSTRAINT playbook_runs_playbook_id_fkey FOREIGN KEY (playbook_id) REFERENCES public.research_playbooks(id) ON DELETE CASCADE;

--
-- Name: push_devices push_devices_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_devices
    ADD CONSTRAINT push_devices_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.auth_sessions(id) ON DELETE CASCADE;

--
-- Name: push_devices push_devices_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_devices
    ADD CONSTRAINT push_devices_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: signals signals_company_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signals
    ADD CONSTRAINT signals_company_entity_id_fkey FOREIGN KEY (company_entity_id) REFERENCES public.company_entities(id);

--
-- Name: signals signals_person_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signals
    ADD CONSTRAINT signals_person_entity_id_fkey FOREIGN KEY (person_entity_id) REFERENCES public.person_entities(id);

--
-- Name: watch_subscriptions watch_subscriptions_company_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.watch_subscriptions
    ADD CONSTRAINT watch_subscriptions_company_entity_id_fkey FOREIGN KEY (company_entity_id) REFERENCES public.company_entities(id);

--
-- Name: watch_subscriptions watch_subscriptions_person_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.watch_subscriptions
    ADD CONSTRAINT watch_subscriptions_person_entity_id_fkey FOREIGN KEY (person_entity_id) REFERENCES public.person_entities(id);

--
-- Name: workbook_enrichments workbook_enrichments_workbook_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_enrichments
    ADD CONSTRAINT workbook_enrichments_workbook_id_fkey FOREIGN KEY (workbook_id) REFERENCES public.workbooks(id) ON DELETE CASCADE;

--
-- Name: workbook_rows workbook_rows_company_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_rows
    ADD CONSTRAINT workbook_rows_company_entity_id_fkey FOREIGN KEY (company_entity_id) REFERENCES public.company_entities(id);

--
-- Name: workbook_rows workbook_rows_employment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_rows
    ADD CONSTRAINT workbook_rows_employment_id_fkey FOREIGN KEY (employment_id) REFERENCES public.person_employments(id);

--
-- Name: workbook_rows workbook_rows_person_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_rows
    ADD CONSTRAINT workbook_rows_person_entity_id_fkey FOREIGN KEY (person_entity_id) REFERENCES public.person_entities(id);

--
-- Name: workbook_rows workbook_rows_workbook_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_rows
    ADD CONSTRAINT workbook_rows_workbook_id_fkey FOREIGN KEY (workbook_id) REFERENCES public.workbooks(id) ON DELETE CASCADE;

--
-- Name: workbook_views workbook_views_workbook_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workbook_views
    ADD CONSTRAINT workbook_views_workbook_id_fkey FOREIGN KEY (workbook_id) REFERENCES public.workbooks(id) ON DELETE CASCADE;

--
-- Name: workspace_member_permissions workspace_member_permissions_workspace_id_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_member_permissions
    ADD CONSTRAINT workspace_member_permissions_workspace_id_user_id_fkey FOREIGN KEY (workspace_id, user_id) REFERENCES public.workspace_members(workspace_id, user_id);

--
-- Name: workspace_members workspace_members_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_members
    ADD CONSTRAINT workspace_members_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);

--
-- Name: workspace_memory workspace_memory_created_by_user_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_memory
    ADD CONSTRAINT workspace_memory_created_by_user_fkey FOREIGN KEY (created_by_user) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: workspace_memory workspace_memory_updated_by_user_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_memory
    ADD CONSTRAINT workspace_memory_updated_by_user_fkey FOREIGN KEY (updated_by_user) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: workspace_oidc_identities workspace_oidc_identities_workspace_id_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_oidc_identities
    ADD CONSTRAINT workspace_oidc_identities_workspace_id_user_id_fkey FOREIGN KEY (workspace_id, user_id) REFERENCES public.workspace_members(workspace_id, user_id);

--
-- Name: workspace_scim_group_members workspace_scim_group_members_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_scim_group_members
    ADD CONSTRAINT workspace_scim_group_members_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.workspace_scim_groups(id) ON DELETE CASCADE;

--
-- Name: workspace_scim_groups workspace_scim_groups_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_scim_groups
    ADD CONSTRAINT workspace_scim_groups_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);

--
-- Name: workspace_scim_tokens workspace_scim_tokens_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_scim_tokens
    ADD CONSTRAINT workspace_scim_tokens_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);

--
-- Name: workspace_scim_users workspace_scim_users_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_scim_users
    ADD CONSTRAINT workspace_scim_users_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);

--
-- Name: workspace_settings workspace_settings_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_settings
    ADD CONSTRAINT workspace_settings_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id);

--
-- Name: audience_destinations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.audience_destinations ENABLE ROW LEVEL SECURITY;

--
-- Name: audience_members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.audience_members ENABLE ROW LEVEL SECURITY;

--
-- Name: audience_membership_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.audience_membership_events ENABLE ROW LEVEL SECURITY;

--
-- Name: audiences; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.audiences ENABLE ROW LEVEL SECURITY;

--
-- Name: cell_traces; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.cell_traces ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_conversations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_conversations ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_tool_approvals; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_tool_approvals ENABLE ROW LEVEL SECURITY;

--
-- Name: collection_job_stages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.collection_job_stages ENABLE ROW LEVEL SECURITY;

--
-- Name: collection_jobs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.collection_jobs ENABLE ROW LEVEL SECURITY;

--
-- Name: company_entities; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.company_entities ENABLE ROW LEVEL SECURITY;

--
-- Name: company_identifiers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.company_identifiers ENABLE ROW LEVEL SECURITY;

--
-- Name: connector_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.connector_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: credit_ledger_entries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.credit_ledger_entries ENABLE ROW LEVEL SECURITY;

--
-- Name: destination_deliveries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.destination_deliveries ENABLE ROW LEVEL SECURITY;

--
-- Name: destination_inbound_receipts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.destination_inbound_receipts ENABLE ROW LEVEL SECURITY;

--
-- Name: destination_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.destination_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: email_verify_cache; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_verify_cache ENABLE ROW LEVEL SECURITY;

--
-- Name: enrichment_cache; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.enrichment_cache ENABLE ROW LEVEL SECURITY;

--
-- Name: entity_blocking_keys; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.entity_blocking_keys ENABLE ROW LEVEL SECURITY;

--
-- Name: entity_merge_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.entity_merge_log ENABLE ROW LEVEL SECURITY;

--
-- Name: entity_review_pairs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.entity_review_pairs ENABLE ROW LEVEL SECURITY;

--
-- Name: governance_audit_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.governance_audit_events ENABLE ROW LEVEL SECURITY;

--
-- Name: leads; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;

--
-- Name: legacy_record_links; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.legacy_record_links ENABLE ROW LEVEL SECURITY;

--
-- Name: llm_usage_daily; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.llm_usage_daily ENABLE ROW LEVEL SECURITY;

--
-- Name: mcp_audit_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.mcp_audit_log ENABLE ROW LEVEL SECURITY;

--
-- Name: outreach_drafts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.outreach_drafts ENABLE ROW LEVEL SECURITY;

--
-- Name: outreach_drafts outreach_drafts_workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY outreach_drafts_workspace_isolation ON public.outreach_drafts USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: outreach_enrollments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.outreach_enrollments ENABLE ROW LEVEL SECURITY;

--
-- Name: outreach_inbound_messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.outreach_inbound_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: outreach_sends; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.outreach_sends ENABLE ROW LEVEL SECURITY;

--
-- Name: outreach_sequences; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.outreach_sequences ENABLE ROW LEVEL SECURITY;

--
-- Name: outreach_suppressions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.outreach_suppressions ENABLE ROW LEVEL SECURITY;

--
-- Name: person_employments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.person_employments ENABLE ROW LEVEL SECURITY;

--
-- Name: person_entities; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.person_entities ENABLE ROW LEVEL SECURITY;

--
-- Name: person_identifiers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.person_identifiers ENABLE ROW LEVEL SECURITY;

--
-- Name: playbook_results; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.playbook_results ENABLE ROW LEVEL SECURITY;

--
-- Name: playbook_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.playbook_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: poll_budget_ledger; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.poll_budget_ledger ENABLE ROW LEVEL SECURITY;

--
-- Name: push_devices; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.push_devices ENABLE ROW LEVEL SECURITY;

--
-- Name: record_external_identities; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.record_external_identities ENABLE ROW LEVEL SECURITY;

--
-- Name: record_field_owners; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.record_field_owners ENABLE ROW LEVEL SECURITY;

--
-- Name: record_imports; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.record_imports ENABLE ROW LEVEL SECURITY;

--
-- Name: record_observations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.record_observations ENABLE ROW LEVEL SECURITY;

--
-- Name: record_workflows; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.record_workflows ENABLE ROW LEVEL SECURITY;

--
-- Name: research_playbooks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.research_playbooks ENABLE ROW LEVEL SECURITY;

--
-- Name: retention_policies; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.retention_policies ENABLE ROW LEVEL SECURITY;

--
-- Name: retention_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.retention_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: signals; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.signals ENABLE ROW LEVEL SECURITY;

--
-- Name: trigger_action_results; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.trigger_action_results ENABLE ROW LEVEL SECURITY;

--
-- Name: trigger_cap_reservations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.trigger_cap_reservations ENABLE ROW LEVEL SECURITY;

--
-- Name: trigger_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.trigger_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: triggers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.triggers ENABLE ROW LEVEL SECURITY;

--
-- Name: watch_subscriptions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.watch_subscriptions ENABLE ROW LEVEL SECURITY;

--
-- Name: workbook_activity; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workbook_activity ENABLE ROW LEVEL SECURITY;

--
-- Name: workbook_enrichments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workbook_enrichments ENABLE ROW LEVEL SECURITY;

--
-- Name: workbook_ingest_idempotency; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workbook_ingest_idempotency ENABLE ROW LEVEL SECURITY;

--
-- Name: workbook_rows; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workbook_rows ENABLE ROW LEVEL SECURITY;

--
-- Name: workbook_spend_attempts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workbook_spend_attempts ENABLE ROW LEVEL SECURITY;

--
-- Name: workbook_spend_attempts workbook_spend_attempts_workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workbook_spend_attempts_workspace_isolation ON public.workbook_spend_attempts USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workbook_views; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workbook_views ENABLE ROW LEVEL SECURITY;

--
-- Name: workbooks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workbooks ENABLE ROW LEVEL SECURITY;

--
-- Name: workspace_credits; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workspace_credits ENABLE ROW LEVEL SECURITY;

--
-- Name: audience_destinations workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.audience_destinations USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: audience_members workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.audience_members USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: audience_membership_events workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.audience_membership_events USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: audiences workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.audiences USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: cell_traces workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.cell_traces USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: chat_conversations workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.chat_conversations USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: chat_messages workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.chat_messages USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: chat_tool_approvals workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.chat_tool_approvals USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: collection_job_stages workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.collection_job_stages USING ((workspace_id = current_setting('app.workspace_id'::text, true))) WITH CHECK ((workspace_id = current_setting('app.workspace_id'::text, true)));

--
-- Name: collection_jobs workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.collection_jobs USING ((workspace_id = current_setting('app.workspace_id'::text, true))) WITH CHECK ((workspace_id = current_setting('app.workspace_id'::text, true)));

--
-- Name: company_entities workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.company_entities USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: company_identifiers workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.company_identifiers USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: connector_runs workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.connector_runs USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: credit_ledger_entries workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.credit_ledger_entries USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: destination_deliveries workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.destination_deliveries USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: destination_inbound_receipts workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.destination_inbound_receipts USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: destination_runs workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.destination_runs USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: email_verify_cache workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.email_verify_cache USING ((workspace_id = current_setting('app.workspace_id'::text, true))) WITH CHECK ((workspace_id = current_setting('app.workspace_id'::text, true)));

--
-- Name: enrichment_cache workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.enrichment_cache USING ((workspace_id = current_setting('app.workspace_id'::text, true))) WITH CHECK ((workspace_id = current_setting('app.workspace_id'::text, true)));

--
-- Name: entity_blocking_keys workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.entity_blocking_keys USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: entity_merge_log workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.entity_merge_log USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: entity_review_pairs workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.entity_review_pairs USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: governance_audit_events workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.governance_audit_events USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: leads workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.leads USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: legacy_record_links workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.legacy_record_links USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: llm_usage_daily workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.llm_usage_daily USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: mcp_audit_log workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.mcp_audit_log USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: outreach_enrollments workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.outreach_enrollments USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: outreach_inbound_messages workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.outreach_inbound_messages USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: outreach_sends workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.outreach_sends USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: outreach_sequences workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.outreach_sequences USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: outreach_suppressions workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.outreach_suppressions USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: person_employments workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.person_employments USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: person_entities workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.person_entities USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: person_identifiers workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.person_identifiers USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: playbook_results workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.playbook_results USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: playbook_runs workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.playbook_runs USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: poll_budget_ledger workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.poll_budget_ledger USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: push_devices workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.push_devices USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: record_external_identities workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.record_external_identities USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: record_field_owners workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.record_field_owners USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: record_imports workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.record_imports USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: record_observations workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.record_observations USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: record_workflows workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.record_workflows USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: research_playbooks workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.research_playbooks USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: retention_policies workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.retention_policies USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: retention_runs workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.retention_runs USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: signals workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.signals USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: trigger_action_results workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.trigger_action_results USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: trigger_cap_reservations workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.trigger_cap_reservations USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: trigger_runs workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.trigger_runs USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: triggers workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.triggers USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: watch_subscriptions workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.watch_subscriptions USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workbook_activity workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.workbook_activity USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workbook_enrichments workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.workbook_enrichments USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workbook_ingest_idempotency workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.workbook_ingest_idempotency USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workbook_rows workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.workbook_rows USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workbook_views workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.workbook_views USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workbooks workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.workbooks USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workspace_credits workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.workspace_credits USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workspace_member_permissions workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.workspace_member_permissions USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workspace_memory workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.workspace_memory USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workspace_scim_group_members workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.workspace_scim_group_members USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workspace_scim_groups workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.workspace_scim_groups USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workspace_scim_users workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.workspace_scim_users USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workspace_settings workspace_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_isolation ON public.workspace_settings USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- Name: workspace_member_permissions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workspace_member_permissions ENABLE ROW LEVEL SECURITY;

--
-- Name: workspace_memory; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workspace_memory ENABLE ROW LEVEL SECURITY;

--
-- Name: workspace_scim_group_members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workspace_scim_group_members ENABLE ROW LEVEL SECURITY;

--
-- Name: workspace_scim_groups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workspace_scim_groups ENABLE ROW LEVEL SECURITY;

--
-- Name: workspace_scim_users; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workspace_scim_users ENABLE ROW LEVEL SECURITY;

--
-- Name: workspace_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workspace_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: send_approvals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.send_approvals (
    id bigint GENERATED BY DEFAULT AS IDENTITY NOT NULL,
    workspace_id character varying(64) NOT NULL,
    idempotency_key text NOT NULL,
    sequence_id character varying,
    enrollment_id integer,
    lead_id integer,
    step_number integer,
    to_email text NOT NULL,
    kind text DEFAULT 'cold'::text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    approval_method text,
    decided_by_user_id integer,
    decided_at timestamp with time zone,
    decision_note text DEFAULT ''::text NOT NULL,
    block_reason text DEFAULT ''::text NOT NULL,
    jurisdiction jsonb DEFAULT '{}'::jsonb NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    content_hash character varying(64) DEFAULT ''::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT send_approvals_auto_warm_check CHECK (((approval_method IS DISTINCT FROM 'auto_warm'::text) OR (kind = 'warm'::text))),
    CONSTRAINT send_approvals_human_check CHECK (((status <> 'approved'::text) OR (approval_method = 'auto_warm'::text) OR (decided_by_user_id IS NOT NULL))),
    CONSTRAINT send_approvals_kind_check CHECK ((kind = ANY (ARRAY['cold'::text, 'warm'::text]))),
    CONSTRAINT send_approvals_method_check CHECK (((approval_method IS NULL) OR (approval_method = ANY (ARRAY['human'::text, 'auto_warm'::text])))),
    CONSTRAINT send_approvals_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'blocked'::text])))
);

ALTER TABLE ONLY public.send_approvals FORCE ROW LEVEL SECURITY;

ALTER TABLE ONLY public.send_approvals
    ADD CONSTRAINT send_approvals_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.send_approvals
    ADD CONSTRAINT send_approvals_ws_key UNIQUE (workspace_id, idempotency_key);

CREATE INDEX send_approvals_ws_status ON public.send_approvals USING btree (workspace_id, status, id DESC);

ALTER TABLE public.send_approvals ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspace_isolation ON public.send_approvals USING (((workspace_id)::text = current_setting('app.workspace_id'::text, true))) WITH CHECK (((workspace_id)::text = current_setting('app.workspace_id'::text, true)));

--
-- PostgreSQL database dump complete
--

