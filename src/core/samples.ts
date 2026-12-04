/** Fictional sample content used for first run, tests and design previews. */

export const SAMPLE_RESUME_MD = `---
name: Alex Morgan
headline: Senior Software Engineer
location: Austin, TX
email: alex.morgan@example.com
phone: +1 (555) 013-2048
links:
  - label: GitHub
    url: github.com/alexmorgan
  - label: LinkedIn
    url: linkedin.com/in/alexmorgan
---

## Summary

Backend-leaning software engineer with nine years of experience building payment and data platforms. Led teams of four to eight engineers, cut infrastructure cost, and shipped systems used by millions of customers.

## Experience

### Northwind Payments — Senior Software Engineer
*Mar 2021 – Present | Austin, TX (Remote)*

- Led a team of 6 to rebuild the card-authorization service in Go, reducing p99 latency from 480 ms to 140 ms.
- Designed an idempotent ledger pipeline that processes 12M transactions per day with zero reconciliation breaks over 18 months.
- Cut cloud spend by 31% by right-sizing Kubernetes workloads and moving batch jobs to spot capacity.
- Mentored five engineers; two were promoted to senior within two years.

### Brightside Analytics — Software Engineer
*Jun 2017 – Feb 2021 | Denver, CO*

- Built the event-ingestion API (Python, Kafka) handling 40k events per second.
- Introduced contract testing across 14 services, cutting integration incidents by 45%.
- Shipped a self-serve reporting module adopted by 200+ customers in its first quarter.

## Education

### University of Colorado Boulder — B.S. Computer Science
*2013 – 2017 | Boulder, CO*

## Skills

- **Languages:** Go, Python, TypeScript, SQL
- **Infrastructure:** Kubernetes, Terraform, AWS, PostgreSQL, Kafka
- **Practices:** Distributed systems, incident response, technical mentoring

## Projects

### OpenLedger — Open-source double-entry ledger library
*2022 – Present*

- Maintainer of a Go library with 2.4k GitHub stars and more than 30 contributors.
`;

export const SAMPLE_CV_MD = `---
name: Dr. Priya Raman
headline: Assistant Professor of Computer Science
location: Pune, India
email: priya.raman@example.edu
phone: +91 98765 43210
links:
  - label: Website
    url: priyaraman.example.edu
  - label: Google Scholar
    url: scholar.google.com/citations?user=example
---

## Research Interests

Machine learning for scientific discovery, graph neural networks, and reproducible research tooling.

## Education

### Indian Institute of Science — Ph.D. Computer Science
*2014 – 2019 | Bengaluru, India*

- Thesis: Message passing on sparse relational structure. Advisor: Prof. R. Iyer.

### IIT Bombay — B.Tech. Computer Science and Engineering
*2010 – 2014 | Mumbai, India*

## Academic Appointments

### Ashoka Institute of Technology — Assistant Professor
*Aug 2021 – Present | Pune, India*

- Lead a lab of eight graduate students and two postdoctoral researchers.
- Teach graduate machine learning and undergraduate algorithms (average rating 4.7 / 5).

### Max Planck Institute — Postdoctoral Researcher
*Sep 2019 – Jul 2021 | Tübingen, Germany*

- Developed benchmark suites for graph learning adopted by three external groups.

## Publications

- **Raman, P.**, Iyer, R. (2023). Sparse relational message passing at scale. *Proceedings of NeurIPS*.
- Meyer, L., **Raman, P.** (2022). A benchmark for graph learning under distribution shift. *ICML*.
- **Raman, P.** (2021). Reproducible pipelines for scientific machine learning. *Journal of Open Source Software*, 6(59).
- Kapoor, A., **Raman, P.**, Iyer, R. (2019). Learning on relational data without joins. *ICLR*.

## Grants

- Principal Investigator, *Graph learning for materials discovery*, DST, INR 4.5M (2022 – 2025).
- Co-Investigator, *Open tooling for reproducible ML*, Wellcome Trust, GBP 120k (2021 – 2023).

## Teaching

### CS 6230 — Graduate Machine Learning
*2022 – Present*

- Designed the course around weekly reproducible lab notebooks; enrollment grew from 24 to 61.

## Awards

- Best Paper Honorable Mention, NeurIPS 2023.
- Young Investigator Award, Indian National Science Academy, 2024.
`;
