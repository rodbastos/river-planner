import unittest

import numpy as np
from rasterio.io import MemoryFile
from rasterio.transform import from_origin

from dem import _bilinear_sample


class DemTest(unittest.TestCase):
    def test_centres_interpolation_and_edges(self):
        with MemoryFile() as mem, mem.open(
            driver="GTiff", width=3, height=2, count=1, dtype="float32",
            nodata=-9999, transform=from_origin(0, 2, 1, 1),
        ) as tile:
            tile.write(np.array([[100, 90, 80], [80, 70, -9999]], dtype="float32"), 1)
            self.assertEqual(_bilinear_sample(tile, 0.5, 1.5), 100)
            self.assertEqual(_bilinear_sample(tile, 1, 1), 85)
            self.assertEqual(_bilinear_sample(tile, 2.5, 1.5), 80)
            self.assertEqual(_bilinear_sample(tile, 1, 0.1), 75)
            self.assertEqual(_bilinear_sample(tile, 2, 1), 80)
            self.assertIsNone(_bilinear_sample(tile, 2.5, 0.5))
