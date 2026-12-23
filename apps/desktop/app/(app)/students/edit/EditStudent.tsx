'use client'
import { useRouter, useSearchParams } from 'next/navigation'
import { useForm } from 'react-hook-form'
import { useState, useEffect, useRef } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { ArrowLeft, Save, Trash2, Camera, X } from 'lucide-react'
import { api, Class, Parent, Student } from '@/lib/api'
import { readPhoto } from '@/lib/photo'
import { toTitleCase, errorMessage } from '@/lib/utils'

interface StudentForm {
  name: string
  gender: string
  dob: string
  classId: string
  parentId?: string
  phone?: string
  address?: string
}

const inp: React.CSSProperties = {
  width: '100%', padding: '9px 13px',
  background: 'var(--surface-2)', border: '1.5px solid var(--border)',
  borderRadius: 8, fontFamily: 'var(--font-body)', fontSize: 13,
  color: 'var(--text-primary)', outline: 'none', boxSizing: 'border-box',
}
const lbl = (t: string, req = false) => (
  <label style={{ display: 'block', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
    {t}{req && <span style={{ color: '#b91c1c', marginLeft: 2 }}>*</span>}
  </label>
)

export default function EditStudent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const studentId = searchParams.get('id') ?? ''

  const { register, handleSubmit, reset } = useForm<StudentForm>()
  const [classes, setClasses] = useState<Class[]>([])
  const [parents, setParents] = useState<Parent[]>([])
  const [loading, setLoading] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [fetchLoading, setFetchLoading] = useState(true)
  const [error, setError] = useState('')
  const [photo, setPhoto] = useState<string | null>(null)
  /** The pupil as this form showed them when it opened. */
  const [opened, setOpened] = useState<Student | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    api.getClasses().then(setClasses).catch(() => {})
    api.getParents().then(setParents).catch(() => {})
    api.getStudent(studentId).then(student => {
      setOpened(student)
      setPhoto(student.photoUrl ?? null)
      reset({
        name: student.name,
        gender: student.gender === 'female' ? 'Female' : 'Male',
        dob: student.dateOfBirth,
        classId: student.classId,
        parentId: student.parentId ?? '',
        phone: student.phone ?? '',
        address: student.address ?? '',
      })
    }).catch((e: unknown) => setError(errorMessage(e))).finally(() => setFetchLoading(false))
  }, [studentId, reset])

  function handlePhotoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setError('')
    readPhoto(file).then(setPhoto, (err: unknown) => setError(errorMessage(err)))
  }

  async function onSubmit(data: StudentForm) {
    if (!opened) { setError('This student could not be loaded. Go back and open them again.'); return }
    setLoading(true); setError('')
    try {
      await api.updateStudent(opened, {
        name: data.name === opened.name ? opened.name : toTitleCase(data.name),
        gender: data.gender.toLowerCase() as 'male' | 'female',
        dateOfBirth: data.dob,
        classId: data.classId,
        parentId: data.parentId || null,
        phone: data.phone || null,
        address: data.address || null,
        photoUrl: photo,
      })
      router.push(`/students/detail?id=${studentId}`)
    } catch (e: unknown) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }

  async function handleDelete() {
    if (!confirm('Are you sure you want to delete this student? This cannot be undone.')) return
    setDeleting(true)
    try {
      await api.deleteStudent(studentId)
      router.push('/students')
    } catch (e: unknown) {
      setError(errorMessage(e))
      setDeleting(false)
    }
  }

  if (fetchLoading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', fontFamily: 'var(--font-body)', color: 'var(--text-muted)' }}>
        Loading…
      </div>
    )
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--cream)' }}>
      <div style={{ padding: 'clamp(16px,4vw,28px) clamp(16px,4vw,32px) clamp(14px,3vw,24px)', background: 'var(--surface)', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <Link href={`/students/detail?id=${studentId}`} style={{ width: 34, height: 34, borderRadius: 9, background: 'var(--surface-2)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)', textDecoration: 'none', flexShrink: 0 }}>
            <ArrowLeft size={16} />
          </Link>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
              <div style={{ width: 24, height: 3, background: 'var(--gold)', borderRadius: 2 }} />
              <span style={{ fontFamily: 'var(--font-body)', fontSize: 10, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--gold)', fontWeight: 700 }}>Students</span>
            </div>
            <h1 style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(18px,4vw,24px)', fontWeight: 700, color: 'var(--navy)', letterSpacing: '-0.02em' }}>Edit Student</h1>
          </div>
        </div>
        <button onClick={handleDelete} disabled={deleting} style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '9px 16px', background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca', borderRadius: 9, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: deleting ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap' }}>
          <Trash2 size={14} /> {deleting ? 'Deleting…' : 'Delete Student'}
        </button>
      </div>
      <div style={{ padding: 'clamp(12px,3vw,28px) clamp(16px,4vw,32px)', maxWidth: 680 }}>
        <form onSubmit={handleSubmit(onSubmit)}>
          {error && <div style={{ marginBottom: 16, padding: '12px 16px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca', fontFamily: 'var(--font-body)', fontSize: 13, color: '#b91c1c' }}>{error}</div>}
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden', marginBottom: 16 }}>
            <div style={{ padding: '14px 22px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)', fontFamily: 'var(--font-heading)', fontSize: 13, fontWeight: 700, color: 'var(--navy)' }}>Personal Details</div>
            <div style={{ padding: '22px' }}>
              {/* Photo Upload */}
              <div style={{ marginBottom: 18, display: 'flex', alignItems: 'center', gap: 16 }}>
                <div onClick={() => fileRef.current?.click()} style={{ width: 80, height: 80, borderRadius: '50%', border: '2px dashed var(--border)', background: 'var(--surface-2)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', overflow: 'hidden', flexShrink: 0 }}>
                  {photo ? <Image src={photo} alt="Photo preview" width={80} height={80} unoptimized style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <><Camera size={20} color="var(--text-muted)" /><span style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4, fontFamily: 'var(--font-body)' }}>Photo</span></>}
                </div>
                <div>
                  <button type="button" onClick={() => fileRef.current?.click()} style={{ fontSize: 12, padding: '6px 14px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 7, cursor: 'pointer', fontFamily: 'var(--font-body)', color: 'var(--text-secondary)' }}>Change Photo</button>
                  {photo && <button type="button" onClick={() => { setPhoto(null); if (fileRef.current) fileRef.current.value = '' }} style={{ marginLeft: 8, fontSize: 12, padding: '6px 10px', background: 'none', border: 'none', cursor: 'pointer', color: '#dc2626' }}><X size={13} /></button>}
                  <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4, fontFamily: 'var(--font-body)' }}>Optional · JPG, PNG</p>
                </div>
                <input ref={fileRef} type="file" accept="image/*" onChange={handlePhotoChange} style={{ display: 'none' }} />
              </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 16 }}>
              <div style={{ gridColumn: '1 / -1' }}>{lbl('Full Name', true)}<input {...register('name', { required: true })} style={inp} /></div>
              <div>{lbl('Gender', true)}<select {...register('gender', { required: true })} style={{ ...inp, cursor: 'pointer' } as React.CSSProperties}><option value="Male">Male</option><option value="Female">Female</option></select></div>
              <div>{lbl('Date of Birth')}<input type="date" {...register('dob')} style={inp} /></div>
              <div>{lbl('Phone')}<input {...register('phone')} style={inp} placeholder="+233 XX XXX XXXX" /></div>
              <div>{lbl('Address')}<input {...register('address')} style={inp} placeholder="Town / Area, Region" /></div>
            </div>
            </div>
          </div>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden', marginBottom: 16 }}>
            <div style={{ padding: '14px 22px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)', fontFamily: 'var(--font-heading)', fontSize: 13, fontWeight: 700, color: 'var(--navy)' }}>Academic & Family</div>
            <div style={{ padding: '22px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 16 }}>
              <div>{lbl('Class', true)}<select {...register('classId', { required: true })} style={{ ...inp, cursor: 'pointer' } as React.CSSProperties}><option value="">Select class</option>{classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
              <div>{lbl('Parent / Guardian')}<select {...register('parentId')} style={{ ...inp, cursor: 'pointer' } as React.CSSProperties}><option value="">No parent linked</option>{parents.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="submit" disabled={loading} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '10px 22px', background: loading ? 'var(--surface-2)' : 'var(--navy)', color: loading ? 'var(--text-muted)' : 'var(--gold-pale)', border: loading ? '1px solid var(--border)' : 'none', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: loading ? 'not-allowed' : 'pointer' }}>
              <Save size={15} /> {loading ? 'Saving…' : 'Save Changes'}
            </button>
            <Link href={`/students/detail?id=${studentId}`} style={{ display: 'inline-flex', alignItems: 'center', padding: '10px 20px', background: 'var(--surface)', color: 'var(--text-secondary)', border: '1px solid var(--border)', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, textDecoration: 'none' }}>Cancel</Link>
          </div>
        </form>
      </div>
    </div>
  )
}
