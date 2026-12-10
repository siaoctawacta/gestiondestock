import { Navigate, useSearchParams } from 'react-router-dom'

/** L'écran Stocks est fusionné dans Produits : les anciens liens (/inventory?filter=…) y mènent avec le même filtre. */
export default function Inventory() {
  const [params] = useSearchParams()
  const q = params.toString()
  return <Navigate to={`/products${q ? `?${q}` : ''}`} replace />
}
