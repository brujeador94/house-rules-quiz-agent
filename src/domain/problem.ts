/** Something the caller did or must know about. The HTTP layer turns each code into a status. */
export type ProblemCode =
  | 'not_found'
  | 'unauthorized'
  | 'link_expired'
  | 'unknown_option'
  | 'too_many_options'
  | 'already_answered'
  | 'attempt_completed'
  | 'retake_not_allowed'
  | 'quiz_not_finished'
  | 'not_enough_rules'
  | 'rules_url_refused'
  | 'rules_unavailable';

export class Problem extends Error {
  override name = 'Problem';
  readonly code: ProblemCode;

  constructor(code: ProblemCode, message: string) {
    super(message);
    this.code = code;
  }
}
