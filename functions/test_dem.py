import unittest
from unittest.mock import patch

import numpy as np
from rasterio.io import MemoryFile
from rasterio.transform import from_origin

import dem
from dem import _bilinear_sample, path_cells, ALOS_AW3D30


def tiny_tile(data, nodata=-9999):
    mem = MemoryFile()
    tile = mem.open(
        driver="GTiff", width=5, height=5, count=1, dtype="float32",
        nodata=nodata, transform=from_origin(0, 0.005, 0.001, 0.001),
    )
    tile.write(np.array(data, dtype="float32"), 1)
    return mem, tile


def tiny_wbm(data):
    mem = MemoryFile()
    tile = mem.open(
        driver="GTiff", width=5, height=5, count=1, dtype="uint8",
        transform=from_origin(0, 0.005, 0.001, 0.001),
    )
    tile.write(np.array(data, dtype="uint8"), 1)
    return mem, tile


class DemTest(unittest.TestCase):
    def test_centres_interpolation_and_edges(self):
        with MemoryFile() as mem, mem.open(
            driver="GTiff", width=3, height=2, count=1, dtype="float32",
            nodata=-9999, transform=from_origin(0, 2, 1, 1),
        ) as tile:
            tile.write(np.array([[100, 90, 80], [80, 70, -9999]], dtype="float32"), 1)
            self.assertEqual(_bilinear_sample(tile, 0.5, 1.5)["elev"], 100)
            self.assertEqual(_bilinear_sample(tile, 1, 1)["elev"], 85)
            self.assertEqual(_bilinear_sample(tile, 2.5, 1.5)["elev"], 80)
            self.assertEqual(_bilinear_sample(tile, 1, 0.1)["elev"], 75)
            self.assertEqual(_bilinear_sample(tile, 2, 1)["elev"], 80)
            self.assertIsNone(_bilinear_sample(tile, 2.5, 0.5)["elev"])
            self.assertEqual(_bilinear_sample(tile, 1, 1)["native"], 70)
            self.assertIsNone(_bilinear_sample(tile, 1, 1)["wbm"])

    def test_conditioned_bilinear_keeps_water_class(self):
        dem_mem, dem_tile = tiny_tile([
            [100, 100, 100, 100, 100],
            [100, 100, 100, 100, 100],
            [100, 100, 90, 100, 100],
            [100, 100, 100, 100, 100],
            [100, 100, 100, 100, 100],
        ])
        mask = np.zeros((5, 5), dtype="uint8")
        mask[2, 2] = 3  # river cell holding the 90 m level
        wbm_mem, wbm_tile = tiny_wbm(mask)
        with dem_mem, dem_tile, wbm_mem, wbm_tile:
            # Centre inside the river cell: only same-class neighbours count.
            s = _bilinear_sample(dem_tile, 0.0025, 0.0025, wbm_tile)
            self.assertEqual(s["wbm"], 3)
            self.assertEqual(s["native"], 90)
            self.assertEqual(s["elev"], 90)
            # Centre on terrain: the water cell still blends in as before.
            s = _bilinear_sample(dem_tile, 0.0025, 0.0034, wbm_tile)
            self.assertEqual(s["wbm"], 0)
            self.assertTrue(90 < s["elev"] < 100)

    def test_path_cells_reports_elevation_and_class(self):
        dem_mem, dem_tile = tiny_tile(np.arange(25).reshape(5, 5))
        wbm_mem, wbm_tile = tiny_wbm((np.arange(25) % 4).reshape(5, 5))
        urls = {ALOS_AW3D30.dem_url(0, 0): dem_tile}
        def open_any(url):
            return urls.get(url) or wbm_tile
        with dem_mem, wbm_mem, patch.object(dem, "_open_tile", side_effect=open_any):
            path = [(0.0005, 0.0005), (0.0045, 0.0045)]
            self.assertEqual(path_cells(path), {"elev": [20, 16, 12, 8, 4], "wbm": [0, 0, 0, 0, 0]})
            # A bend revisits cell (3, 0) without counting it twice.
            path = [(0.0005, 0.0005), (0.0005, 0.0025), (0.0015, 0.0025), (0.0005, 0.0015)]
            self.assertEqual(path_cells(path), {"elev": [20, 15, 10, 11], "wbm": [0, 3, 2, 3]})
            self.assertIsNone(path_cells([(0.0005, 0.0005)]))

    def test_alos_msk_marks_invalid_and_filled_cells(self):
        dem_mem, dem_tile = tiny_tile(np.arange(25).reshape(5, 5))
        mask = np.zeros((5, 5), dtype="uint8")
        msk_mem, msk_tile = tiny_wbm(mask)

        def open_any(url):
            return dem_tile if url == ALOS_AW3D30.dem_url(0, 0) else msk_tile

        path = [(0.0005, 0.0005), (0.0045, 0.0045)]
        with dem_mem, dem_tile, msk_mem, msk_tile, \
                patch.object(dem, "_open_tile", side_effect=open_any):
            # Raw MSK bytes are reported; plain valid cells read as class 0.
            self.assertEqual(path_cells(path, ALOS_AW3D30),
                             {"elev": [20, 16, 12, 8, 4], "wbm": [0, 0, 0, 0, 0]})
            # A cloud/snow cell (MSK == 1) on the path invalidates the walk.
            mask[2, 2] = 1
            msk_tile.write(mask, 1)
            self.assertIsNone(path_cells(path, ALOS_AW3D30))
            # A void filled by another DEM (MSK >= 4) stays valid.
            mask[2, 2] = 8
            msk_tile.write(mask, 1)
            self.assertEqual(path_cells(path, ALOS_AW3D30),
                             {"elev": [20, 16, 12, 8, 4], "wbm": [0, 0, 8, 0, 0]})

    def test_alos_bilinear_excludes_invalid_neighbour(self):
        data = np.full((5, 5), 100.0)
        data[2, 2] = 50
        dem_mem, dem_tile = tiny_tile(data)
        mask = np.zeros((5, 5), dtype="uint8")
        mask[2, 2] = 1  # cloud/snow: the 50 m centre is unreliable
        msk_mem, msk_tile = tiny_wbm(mask)
        with dem_mem, dem_tile, msk_mem, msk_tile:
            s = _bilinear_sample(dem_tile, 0.0024, 0.0027, msk_tile, ALOS_AW3D30)
            self.assertEqual(s["wbm"], 1)
            self.assertIsNone(s["native"])
            self.assertAlmostEqual(s["elev"], 100)

    def test_alos_tile_naming(self):
        self.assertEqual(
            ALOS_AW3D30.dem_url(-22, -45),
            dem.ALOS_BASE + "/W045.00-W044.00/W045.00-S22.00-W044.00-S21.00-DSM.tiff")
        self.assertEqual(
            ALOS_AW3D30.mask_url(14, 129),
            dem.ALOS_BASE + "/E129.00-E130.00/E129.00-N14.00-E130.00-N15.00-MSK.tiff")
