'use client'
import { useSearchParams } from 'next/navigation'
import { api } from '@/lib/api'
import { OpenRecord } from '@/components/RecordForm'
import StaffForm from '../StaffForm'

async function findStaff(id: string) {
  const member = (await api.getStaff()).find((s) => s.id === id)
  if (!member) throw new Error('This staff member is not on the school’s records any more.')
  return member
}

export default function EditStaff() {
  const id = useSearchParams().get('id') ?? ''
  return (
    <OpenRecord id={id} load={() => findStaff(id)} page={{ section: 'Staff', title: 'Edit Staff Member', back: '/staff' }}>
      {(member) => <StaffForm shown={member} />}
    </OpenRecord>
  )
}
