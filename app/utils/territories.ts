import { collection, getDocs, query, orderBy, deleteDoc, doc } from 'firebase/firestore';
import { db } from './firebase';
import { Territory } from '@/app/types/territory';

// Creating territories from the browser was removed (A-10): use createTerritoryViaApi in territoryApi.ts.

export async function getTerritoriesAsync(): Promise<Territory[]> {
  if (!db) return [];
  
  try {
    const territoriesRef = collection(db, 'territories');
    const q = query(territoriesRef, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    
    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      createdAt: new Date(doc.data().createdAt),
    })) as Territory[];
  } catch (error) {
    console.error('Error loading territories:', error);
    return [];
  }
}

export async function deleteTerritoryAsync(id: string): Promise<void> {
  if (!db) throw new Error('Firestore not initialized');
  
  const territoryRef = doc(db, 'territories', id);
  await deleteDoc(territoryRef);
}

export async function deleteTerritoriesByUserAsync(userId: string): Promise<void> {
  if (!db) return;
  
  const territories = await getTerritoriesAsync();
  const userTerritories = territories.filter(t => t.userId === userId);
  
  for (const territory of userTerritories) {
    await deleteTerritoryAsync(territory.id);
  }
}
