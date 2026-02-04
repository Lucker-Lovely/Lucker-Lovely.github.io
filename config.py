import os

class Config:
    SECRET_KEY = os.environ.get('SECRET_KEY') or 'your-secret-key-here'
    UPLOAD_FOLDER = 'data/uploaded'
    FITS_CACHE = 'fits_cache'
    MAX_CONTENT_LENGTH = 50 * 1024 * 1024  # 50MB
    THREADS_PER_PAGE = 8
    CACHE_TYPE = 'simple'
    
    # SDSS配置
    SDSS_DATA_RELEASE = 'dr16'
    SDSS_IMAGE_URL = "http://skyserver.sdss.org/dr16/SkyServerWS/ImgCutout/getjpeg"
    PANSTARRS_IMAGE_URL = "https://ps1images.stsci.edu/cgi-bin/ps1cutouts"