import type { TailoredResume } from '../../src/core/tailor/resume';

// Invented person and companies only (AGENTS §9).
export const RESUME: TailoredResume = {
  contact: { name: 'Sam Example', email: 'sam@example.com', phone: '+1 555 010 0199', location: 'Austin, TX', linkedin: 'linkedin.com/in/sam-example', website: '' },
  summary: { text: 'Backend engineer with 9 years in Python services.', sourceClaimIds: ['r1', 'r2'] },
  roles: [
    {
      claimId: 'r1',
      company: 'Globex',
      title: 'Senior Python Engineer',
      location: 'Remote',
      dates: 'Jan 2021 – Present',
      bullets: [
        { text: 'Cut API latency by 40% with Redis caching & connection pooling', sourceClaimIds: ['a1'] },
        { text: 'Led a team of 4 on the "payments" rewrite', sourceClaimIds: ['a4'] },
      ],
      fallback: false,
    },
    { claimId: 'r2', company: 'Acme', title: 'Engineer', location: '', dates: '2018 – 2020', bullets: [{ text: 'Built Python dashboards for 1,200 agents', sourceClaimIds: ['a2'] }], fallback: true },
  ],
  projects: [],
  education: [{ claimId: 'e1', school: 'State University', degree: 'BS Computer Science', dates: '2014 – 2018' }],
  credentials: [{ claimId: 'c1', name: 'AWS Certified Developer' }],
  skills: [
    { claimId: 's1', name: 'Kafka', status: 'confirmed', tier: null, confidence: null },
    { claimId: 's2', name: 'Rust', status: 'inferred', tier: 'adjacent', confidence: 0.7 },
    { claimId: 's3', name: 'Go', status: 'inferred', tier: 'adjacent', confidence: 0.7 },
  ],
};
