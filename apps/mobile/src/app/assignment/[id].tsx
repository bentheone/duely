import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { AssignmentDetail } from '@/features/AssignmentDetail';

/** §11.3 #4 Assignment screen (the body lives in features/AssignmentDetail). */
export default function AssignmentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <AssignmentDetail id={id} />;
}
