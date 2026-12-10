import { collection, addDoc, getDocs, query, orderBy, deleteDoc, doc } from 'firebase/firestore';
import { db } from './firebase';
import { Territory } from '@/app/types/territory';

// The web territory tool creates areas through createTerritoryViaApi (A-10).
// Lead Management on this mobile line still saves a polygon with this helper.
export async function saveTerritory(territory: Omit<Territory, 'id'>): Promise<string> {
  if (!db) throw new Error('Firestore not initialized');

  const territoriesRef = collection(db, 'territories');
  const firestoreData = {
    ...territory,
    polygon: territory.polygon.map(p => ({ lat: p.lat, lng: p.lng })),
    createdAt: territory.createdAt.toISOString(),
  };
  const docRef = await addDoc(territoriesRef, firestoreData);
  return docRef.id;
}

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
