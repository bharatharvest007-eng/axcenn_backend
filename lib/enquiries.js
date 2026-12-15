/* Employer enquiry rules shared by the website and admin servers.
   The client-side checks in frontend/lib/enquiry.js mirror validateLead(). */
'use strict';

const INDUSTRIES = ['Construction', 'Manufacturing', 'Engineering', 'Logistics & Skilled Trades', 'Other'];
const TIMELINES = ['Immediately', 'Within 2 weeks', 'Within 30 days', 'Within 60 days', 'Future hiring requirement'];
const STATUSES = ['New', 'Contacted', 'Qualified', 'Closed'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const clean = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

function validateLead(b) {
  const lead = {
    fullName: clean(b.fullName, 100),
    company: clean(b.company, 120),
    email: clean(b.email, 160).toLowerCase(),
    phone: clean(b.phone, 24),
    jobTitle: clean(b.jobTitle, 120),
    industry: String(b.industry || ''),
    location: clean(b.location, 120),
    vacancies: Number(b.vacancies),
    timeline: String(b.timeline || ''),
    requirements: String(b.requirements == null ? '' : b.requirements).trim().slice(0, 2000),
    page: clean(b.page, 200)
  };
  const errors = {};
  if (lead.fullName.length < 2 || !/^[\p{L}][\p{L}\p{M}' .-]*$/u.test(lead.fullName)) errors.fullName = 'Please enter your full name.';
  if (lead.company.length < 2) errors.company = 'Please enter your company name.';
  if (!EMAIL_RE.test(lead.email)) errors.email = 'Please enter a valid business email.';
  if (lead.phone) {
    const digits = lead.phone.replace(/\D/g, '');
    if (!/^\+?[\d\s().-]+$/.test(lead.phone) || digits.length < 7 || digits.length > 15) errors.phone = 'Please enter a valid phone number.';
  }
  if (lead.jobTitle.length < 2) errors.jobTitle = 'Please enter the job title.';
  if (!INDUSTRIES.includes(lead.industry)) errors.industry = 'Please select an industry.';
  if (lead.location.length < 2) errors.location = 'Please enter the hiring location.';
  if (!Number.isInteger(lead.vacancies) || lead.vacancies < 1 || lead.vacancies > 999) errors.vacancies = 'Vacancies must be between 1 and 999.';
  if (!TIMELINES.includes(lead.timeline)) errors.timeline = 'Please select a hiring timeline.';
  if (b.consent !== true) errors.consent = 'Please tick this box so we can store and respond to your enquiry.';
  return { lead, errors };
}

/** Shape sent to the admin dashboard (string id, ISO dates). */
function toAdminJson(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id),
    ref: doc.ref,
    fullName: doc.fullName,
    company: doc.company,
    email: doc.email,
    phone: doc.phone || '',
    jobTitle: doc.jobTitle,
    industry: doc.industry,
    location: doc.location,
    vacancies: doc.vacancies,
    timeline: doc.timeline,
    requirements: doc.requirements || '',
    source: doc.source || 'Website',
    page: doc.page || '',
    status: doc.status,
    notes: doc.notes || '',
    consentAt: doc.consentAt ? doc.consentAt.toISOString() : null,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString()
  };
}

module.exports = { INDUSTRIES, TIMELINES, STATUSES, clean, validateLead, toAdminJson };
