// Official Services Australia terms: payment, card and program names, and the
// plain words inside them. The writing helper never flags these (they are the
// official names, even when a "simpler word" exists), and the spell checker
// accepts them.

export const SA_TERMS = [
  // payments and allowances
  'JobSeeker Payment', 'Youth Allowance', 'Austudy', 'ABSTUDY', 'Age Pension', 'Disability Support Pension',
  'Carer Payment', 'Carer Allowance', 'Carer Supplement', 'Parenting Payment', 'Parenting Payment Single', 'Parenting Payment Partnered',
  'Family Tax Benefit', 'Family Tax Benefit Part A', 'Family Tax Benefit Part B', 'Child Care Subsidy', 'Additional Child Care Subsidy',
  'Paid Parental Leave', 'Parental Leave Pay', 'Dad and Partner Pay', 'Newborn Upfront Payment', 'Newborn Supplement',
  'Double Orphan Pension', 'Rent Assistance', 'Commonwealth Rent Assistance', 'Energy Supplement', 'Pension Supplement',
  'Pharmaceutical Allowance', 'Remote Area Allowance', 'Mobility Allowance', 'Telephone Allowance', 'Utilities Allowance',
  'Crisis Payment', 'Special Benefit', 'Farm Household Allowance', 'Disaster Recovery Payment', 'Disaster Recovery Allowance',
  'Australian Government Disaster Recovery Payment', 'Bereavement Payment', 'Bereavement Allowance', 'Widow Allowance',
  'Partner Allowance', 'Wife Pension', 'Assistance for Isolated Children', 'Student Start-up Loan', 'Relocation Scholarship',
  'Fares Allowance', 'Tertiary Access Payment', 'Child Disability Assistance Payment', 'Essential Medical Equipment Payment',
  'Continence Aids Payment Scheme', 'Seniors Supplement', 'Pension Bonus', 'Work Bonus', 'Home Equity Access Scheme',
  'Pension Loans Scheme', 'Advance payment', 'Language, Literacy and Numeracy Supplement', 'Approved Program of Work Supplement',
  'Clean Energy Supplement', 'Training Supplement', 'Exceptional circumstances',
  // cards and concessions
  'Health Care Card', 'Low Income Health Care Card', 'Pensioner Concession Card', 'Commonwealth Seniors Health Card',
  'Medicare card', 'Medicare Safety Net', 'PBS Safety Net', 'Concession card',
  // tests, rules and processes
  'Income test', 'Assets test', 'Deeming', 'Liquid assets waiting period', "Newly arrived resident's waiting period",
  'Residence rules', 'Australian resident', 'Proof of identity', 'Mutual obligation requirements', 'Employment Income Nil Rate Period',
  'Compensation recovery', 'Debt recovery', 'Formal review', 'Authorised Review Officer', 'Change of circumstances',
  'Reporting period', 'Entitlement period', 'Nominee arrangement', 'Customer Reference Number', 'Centrelink online account',
  'Income Management', 'Child Support', 'Child Dental Benefits Schedule', 'Australian Immunisation Register',
  // organisations and services
  'Services Australia', 'Centrelink', 'Medicare', 'myGov', 'Express Plus', 'Centrepay', 'BasicsCard', 'SmartCard', 'ParentsNext',
  'Workforce Australia', 'Disability Employment Services', 'Department of Social Services', 'Australian Taxation Office',
  'Centrelink Confirmation eServices', 'Proof of Record Ownership',
  // acronyms
  'CRN', 'JSP', 'YA', 'DSP', 'FTB', 'CCS', 'PPL', 'CSHC', 'HCC', 'PCC', 'CRA', 'DSS', 'ATO', 'ARO', 'MOR', 'PBS', 'ACCS',
];

/** Extra words the spell checker accepts (common spellings staff see). */
const EXTRA_WORDS = ['Jobseeker', 'eServices', 'myGov', 'Centrelink', 'Centrepay', 'BasicsCard', 'SmartCard', 'ParentsNext', 'Austudy', 'ABSTUDY', 'Medicare', 'nominee', 'nominees', 'deeming', 'deemed', 'TFN', 'BSB', 'Workforce'];

/** Every word in the official terms, lower case (for "don't flag words within them"). */
export const SA_WORDS = new Set([...SA_TERMS, ...EXTRA_WORDS].flatMap((t) => t.toLowerCase().split(/[^\p{L}'-]+/u)).filter((w) => w.length > 1));

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TERM_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...SA_TERMS].sort((a, b) => b.length - a.length).map(esc).join('|')})(?![\\p{L}\\p{N}])`, 'giu');

/** Ranges of official terms in `text`: [[from, to]]. */
export function termRanges(text) {
  const out = [];
  for (const m of text.matchAll(TERM_RE)) out.push([m.index, m.index + m[0].length]);
  return out;
}
