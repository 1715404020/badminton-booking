const { BASE_URL } = require('../../config');

Page({
  data: {
    venues: [],
    loading: true,
    error: '',
  },

  onShow() {
    this.loadVenues();
  },

  loadVenues() {
    this.setData({ loading: true, error: '' });
    wx.request({
      url: BASE_URL + '/api/venues',
      success: (res) => {
        if (res.statusCode === 200 && res.data && Array.isArray(res.data.venues)) {
          this.setData({ venues: res.data.venues, loading: false });
        } else {
          this.setData({ loading: false, error: '场馆加载失败，请稍后重试' });
        }
      },
      fail: () => {
        this.setData({ loading: false, error: '网络异常，请检查网络后重试' });
      },
    });
  },

  goBook(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/book/book?venue=' + encodeURIComponent(id) });
  },

  onPullDownRefresh() {
    this.loadVenues();
    wx.stopPullDownRefresh();
  },
});
