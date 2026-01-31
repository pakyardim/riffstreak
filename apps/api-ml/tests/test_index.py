from api_ml import index


def test_index():
    assert index.hello() == "Hello api-ml"
