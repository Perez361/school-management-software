'use client'
import { useSearchParams } from 'next/navigation'
import { api } from '@/lib/api'
import { OpenRecord } from '@/components/RecordForm'
import StudentForm from '../StudentForm'

export default function EditStudent() {
  const id = useSearchParams().get('id') ?? ''
  return (
    <OpenRecord id={id} load={() => api.getStudent(id)} page={{ section: 'Students', title: 'Edit Student', back: '/students' }}>
      {(student) => <StudentForm shown={student} />}
    </OpenRecord>
  )
}
