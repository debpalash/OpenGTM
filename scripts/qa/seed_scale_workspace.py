# /// script
# requires-python = ">=3.11"
# dependencies = ["Faker==40.63.0", "python-slugify==8.0.4"]
# ///
"""Stream a deterministic 100k-record fixture to psql. See --help."""
import argparse
import csv
import json
import random
import sys
from pathlib import Path

from faker import Faker
from slugify import slugify

SECTORS = [
    ("Software", "cloud services", "Systems"),
    ("Healthcare", "clinical operations", "Health"),
    ("Manufacturing", "industrial equipment", "Industries"),
    ("Financial Services", "payment operations", "Financial"),
    ("Logistics", "regional distribution", "Freight"),
    ("Renewable Energy", "distributed energy", "Energy"),
    ("Construction", "commercial infrastructure", "Construction"),
    ("Retail", "specialty retail", "Merchants"),
    ("Robotics", "industrial automation", "Robotics"),
    ("Professional Services", "business operations", "Partners"),
]
MARKETS = [
    ("en_US", "Austin", "TX", "United States"), ("en_US", "Boston", "MA", "United States"),
    ("en_US", "Denver", "CO", "United States"), ("en_GB", "London", "England", "United Kingdom"),
    ("en_CA", "Toronto", "Ontario", "Canada"), ("de_DE", "Berlin", "Berlin", "Germany"),
    ("en_IN", "Pune", "Maharashtra", "India"), ("fr_FR", "Lyon", "Auvergne-Rhône-Alpes", "France"),
    ("en_AU", "Sydney", "NSW", "Australia"), ("es_ES", "Madrid", "Madrid", "Spain"),
]
ROLES = [
    ("Sales", "Sales Development Representative", "Individual contributor"),
    ("Sales", "Account Executive", "Individual contributor"),
    ("Marketing", "Demand Generation Manager", "Manager"),
    ("Engineering", "Senior Engineer", "Senior"),
    ("Engineering", "VP of Engineering", "Executive"),
    ("Finance", "Finance Director", "Director"),
    ("Procurement", "Purchasing Manager", "Manager"),
    ("Operations", "Head of Operations", "Director"),
    ("People", "Recruiter", "Individual contributor"),
    ("Executive", "Chief Executive Officer", "Executive"),
]


def main():
    parser = argparse.ArgumentParser(description=__doc__, epilog=(
        "Pipe UTF-8 output to psql -X -v owner_workspace=SOURCE_WORKSPACE_ID. "
        "Creates Scale Lab 100K alongside the owner's existing workspace in one transaction."))
    parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    rng = random.Random(41123)
    locales = {}
    for locale, *_ in MARKETS:
        if locale not in locales:
            locales[locale] = Faker(locale)
            locales[locale].seed_instance(41123 + len(locales))
    sql = Path(__file__).with_suffix(".sql").read_text(encoding="utf-8")
    before, after = sql.split("-- GENERATED CSV --")
    print(before.rstrip())
    writer = csv.writer(sys.stdout, lineterminator="\n")
    companies = []
    weights = []
    for i in range(1, 20_001):
        market = rng.choice(MARKETS)
        fake = locales[market[0]]
        sector, product, suffix = rng.choice(SECTORS)
        name = f"{fake.last_name()} {rng.choice(['Ridge', 'Summit', 'Vale', 'Bay', 'Bridge', 'Harbor', 'Field', 'Park'])} {suffix}"
        host = f"{slugify(name)[:41] or 'group'}-{i:x}.test"
        staff = min(36_000, max(5, round(rng.lognormvariate(4.45, 1.38))))
        companies.append((market, host))
        weights.append(staff ** 0.48)
        fields = dict(name=name, industry=sector, city=market[1], state=market[2], country=market[3],
                      employee_count_exact=staff, description=f"{name} provides {product} for businesses in {market[1]}.")
        score = round(rng.triangular(0, 100, 62))
        fields.update(score=score, score_tier="hot" if score >= 80 else "warm" if score >= 55 else "cold")
        # Leave a small cohort for completeness and enrichment filters. The suffix also
        # distinguishes name-only records in the app's company identity resolver.
        if i % 19:
            fields.update(domain=host, website="https://" + host)
        else:
            fields["name"] += f" ({i})"
        writer.writerow(("company", i, "", json.dumps(fields, ensure_ascii=False), "{}", rng.randrange(180)))
    # Give each account at least one contact, then sample larger employers more frequently.
    employers = list(range(20_000)) + rng.choices(range(20_000), weights=weights, k=60_000)
    rng.shuffle(employers)
    for i, employer in enumerate(employers, 1):
        market, host = companies[employer]
        fake = locales[market[0]]
        first, last = fake.first_name(), fake.last_name()
        fields = dict(full_name=f"{first} {last}", first_name=first, last_name=last,
                      city=market[1], state=market[2], country=market[3])
        if market[3] == "United States" and i % 3:
            area = {"Austin": "512", "Denver": "303", "Boston": "617"}[market[1]]
            fields["phone"] = f"+1 {area} 555-01{i % 100:02d} ext {i}"
        if rng.random() < 0.86:
            fields["email"] = f"{slugify(first)[:16] or 'p'}.{slugify(last)[:20] or 'contact'}.{i:x}@{host}"
            fields["email_verify_status"] = rng.choices(["verified", "risky", "invalid", "unverified"], [58, 7, 3, 32])[0]
        department, title, seniority = rng.choice(ROLES)
        role = dict(department=department, title=title, seniority=seniority)
        writer.writerow(("person", i, employer + 1, json.dumps(fields, ensure_ascii=False), json.dumps(role), rng.randrange(180)))
    print(r"\.")
    print(after)


if __name__ == "__main__":
    main()
