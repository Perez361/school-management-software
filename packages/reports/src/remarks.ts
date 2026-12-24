// Teachers' and headteachers' remarks on report cards, chosen from the
// student's average. The same student always gets the same wording.
import { stableIndex } from '@sms/reports/text'
import { gradeOf } from '@sms/shared/gradebook'

const pick = (pool: string[], studentId: string) => pool[stableIndex(studentId, pool.length)]

export function teacherRemark(avg: number, studentId: string): string {
  const { grade } = gradeOf(avg)
  if (grade === 'A') return pick([
    'Excellent performance this term. Keep it up!',
    'Outstanding work this term. You are a model student.',
    'Brilliant effort! Your dedication is truly commendable.',
    'Superb results! Continue to set the standard for others.',
    'Exceptional performance. We are very proud of your achievement.',
  ], studentId)
  if (grade === 'B') return pick([
    'Very good performance. Continue to put in your best.',
    'Impressive work this term. A little more effort and you will be at the top.',
    'You have done well this term. Keep pushing yourself higher.',
    'Very commendable performance. Stay focused and keep it up.',
    'Good job this term. Your hard work is clearly paying off.',
  ], studentId)
  if (grade === 'C') return pick([
    'Good performance. There is room for improvement.',
    'A decent term overall. With more effort you can achieve much more.',
    'You are on the right track. Keep working hard next term.',
    'Satisfactory performance. Aim higher and you will get there.',
    'Good effort this term. Focus more and results will improve.',
  ], studentId)
  if (grade === 'D') return pick([
    'Average performance. More effort is needed next term.',
    'You can do better. Please spend more time on your studies.',
    'Fair performance. Set higher targets and work towards them.',
    'More commitment is needed. Do not give up — improvement is possible.',
    'You have potential. Channel your energy into your studies.',
  ], studentId)
  return pick([
    'Poor performance. Student needs more attention and support.',
    'Below expectation. Serious effort is required next term.',
    'You need to work harder. Please seek help from your teacher.',
    'Results are below standard. Extra lessons are strongly advised.',
    'Very poor performance. Let us work together to improve next term.',
  ], studentId)
}

export function headRemark(avg: number, studentId: string, isFinalTerm: boolean): string {
  const { grade } = gradeOf(avg)
  if (grade === 'A') return pick(isFinalTerm ? [
    'Outstanding student. Promoted with distinction.',
    'Excellent results. Promoted to the next class with honours.',
    'Remarkable achievement. Moves on with the highest commendation.',
    'A distinguished performance. Promoted with pride.',
    'Top of the class. Well deserved promotion.',
  ] : [
    'Outstanding performance. Keep up the excellent work.',
    'A brilliant student. Maintain this standard throughout the year.',
    'Excellent results. We expect even greater things from you.',
    'Superb effort this term. Continue to lead by example.',
    'Remarkable performance. The school is proud of you.',
  ], studentId)
  if (grade === 'B') return pick(isFinalTerm ? [
    'Good student. Promoted to the next class.',
    'Very good performance. Continue to work hard.',
    'Commendable results. Moves on to the next level.',
    'Well done. Promoted on merit.',
    'Good effort. Continue improving next year.',
  ] : [
    'Very good performance. Keep striving for excellence.',
    'Good student. Maintain this effort through the year.',
    'Commendable work. Push a little harder next term.',
    'Well done this term. Aim for the top.',
    'Good performance. Keep the momentum going.',
  ], studentId)
  if (grade === 'C') return pick(isFinalTerm ? [
    'Satisfactory performance. Promoted to the next class.',
    'Acceptable results. Continue to improve next year.',
    'Passes on to the next class. More effort is expected.',
    'Moves on. Please work harder in the new academic year.',
    'Satisfactory. Promoted — aim higher next year.',
  ] : [
    'Satisfactory performance. There is room to do better.',
    'Keep improving. You are capable of more.',
    'Decent effort. Focus more in the coming term.',
    'Acceptable results. Raise your targets next term.',
    'Satisfactory. Stay consistent and aim higher.',
  ], studentId)
  if (grade === 'D') return pick(isFinalTerm ? [
    'Borderline performance. Promoted — significant improvement expected.',
    'Marginal pass. Must work much harder next year.',
    'Just qualifies for promotion. Do not rest on this.',
    'Promoted on condition. Greater commitment is required.',
    'Passes to the next class. Please take studies more seriously.',
  ] : [
    'Fair performance. Extra effort is required next term.',
    'Below potential. Work harder in the coming term.',
    'Marginal performance. Please commit more to your studies.',
    'More seriousness is needed. You can do much better.',
    'Fair result. Do not settle — push for more next term.',
  ], studentId)
  return pick(isFinalTerm ? [
    'Below standard. Does not qualify for promotion at this time.',
    'Poor performance. Repeating the class is recommended.',
    'Needs significant improvement before advancing.',
    'Results are unsatisfactory. Please see the class teacher.',
    'Performance is below the required standard for promotion.',
  ] : [
    'Needs significant improvement. Please see the class teacher.',
    'Very poor results. Urgent intervention is required.',
    'Below standard. Student must work much harder.',
    'Poor performance. Extra support is strongly advised.',
    'Unsatisfactory results. Serious action must be taken next term.',
  ], studentId)
}
