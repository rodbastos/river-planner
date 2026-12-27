import unittest
from contextlib import closing

from shapely import LineString

from database import ROOT, SOURCE, connect
from route import Network, Reach, RouteError, Snap, read_kml, trace


class RoutingTests(unittest.TestCase):
    def setUp(self):
        self.first = Reach(1, 2, "A", 10, LineString([(0, 0), (1, 0)]))
        self.second = Reach(2, None, "B", 20, LineString([(1, 0), (2, 0)]))
        self.network = {1: self.first, 2: self.second}
        self.start = Snap(self.first, 0.25, 0)
        self.finish = Snap(self.second, 0.5, 0)

    def test_same_reach(self):
        end = Snap(self.first, 0.75, 0)
        line, _ = trace(self.network, self.start, end)
        self.assertEqual(list(line.coords), [(0.25, 0), (0.75, 0)])
        with self.assertRaisesRegex(RouteError, "montante"):
            trace(self.network, end, self.start)
        with self.assertRaisesRegex(RouteError, "coincidentes"):
            trace(self.network, end, end)

    def test_unreachable(self):
        with self.assertRaisesRegex(RouteError, "inacessivel"):
            trace(self.network, self.finish, self.start)

    def test_cycle(self):
        self.first.next_code = 1
        with self.assertRaisesRegex(RouteError, "Ciclo"):
            trace(self.network, self.start, self.finish)

    def test_no_artificial_bridge(self):
        self.second.line = LineString([(1.1, 0), (2, 0)])
        with self.assertRaisesRegex(RouteError, "desconectada"):
            trace(self.network, self.start, self.finish)

    @unittest.skipUnless(SOURCE.exists(), "Local BHO6 required")
    def test_alto_parnaiba(self):
        start, end, ref = read_kml(ROOT / "Tracados-Alto-Parnaiba.kml")
        with closing(connect()) as db:
            network = Network(db)
            a, b = network.candidates(*start)[0], network.candidates(*end)[0]
            line, report = trace(network, a, b)
        self.assertAlmostEqual(report["km"], 118.36, delta=0.01)
        self.assertEqual(report["reaches"], 83)
        self.assertEqual([round(r["km"], 2) for r in report["rivers"]], [39.60, 55.12, 23.64])
        self.assertLess(line.hausdorff_distance(ref), 0.000001)
        self.assertEqual((round(a.reach.area), round(b.reach.area)), (1020, 12786))
