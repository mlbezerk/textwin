export const LTI = 'https://purl.imsglobal.org/spec/lti/claim/';
export const DL = 'https://purl.imsglobal.org/spec/lti-dl/claim/';
export const AGS_CLAIM = 'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint';
export const NRPS_CLAIM = 'https://purl.imsglobal.org/spec/lti-nrps/claim/namesroleservice';

export const SCOPE = {
  lineitem: 'https://purl.imsglobal.org/spec/lti-ags/scope/lineitem',
  score: 'https://purl.imsglobal.org/spec/lti-ags/scope/score',
  members: 'https://purl.imsglobal.org/spec/lti-nrps/scope/contextmembership.readonly',
} as const;

const TEACHER = [
  'membership#Instructor',
  'membership#ContentDeveloper',
  'membership/Instructor#TeachingAssistant',
  'membership#Administrator',
  'institution/person#Administrator',
  'system/person#Administrator',
];

/**
 * Teacher or student, from the LTI role URIs. Teaching assistants, course
 * designers and administrators count as teachers; learners as students.
 */
export function roleOf(roles: unknown): 'teacher' | 'student' | 'other' {
  const list = Array.isArray(roles) ? roles.filter((r): r is string => typeof r === 'string') : [];
  const is = (suffix: string) =>
    list.some((r) => r.endsWith(`/vocab/lis/v2/${suffix}`) || r === suffix.split('#')[1]);
  if (TEACHER.some(is)) return 'teacher';
  if (
    is('membership#Learner') ||
    is('institution/person#Student') ||
    is('institution/person#Learner')
  )
    return 'student';
  return 'other';
}
