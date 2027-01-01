import { Link } from 'react-router-dom';

export default function NotFound() {
  return <main className="home"><div className="home-card">
    <h1>Página não encontrada</h1>
    <Link className="btn" to="/">Ir para a página inicial</Link>
  </div></main>;
}
