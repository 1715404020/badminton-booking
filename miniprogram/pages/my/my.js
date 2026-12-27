const { BASE_URL } = require('../../config');

const STATUS = {
  pending: { text: '待到店', cls: 'st-pending' },
  confirmed: { text: '已确认', cls: 'st-confirmed' },
  checked_in: { text: '已到店', cls: 'st-checked' },
  cancelled: { text: '已取消', cls: 'st-cancelled' },
  expired: { text: '已过期', cls: 'st-expired' },
};

Page({
  data: {
    phone: '',
    bookings: [],
    loading: false,
    searched: false,
    error: '',
  },

  onShow() {
    const saved = wx.getStorageSync('my_phone') || '';
    if (saved) {
      this.setData({ phone: saved });
      this.lookup(saved);
    }
  },

  onPhoneInput(e) {
    this.setData({ phone: e.detail.value });
  },

  doLookup() {
    const phone = (this.data.phone || '').trim();
    if (!/^1\d{10}$/.test(phone)) {
      wx.showToast({ title: '请输入 11 位手机号', icon: 'none' });
      return;
    }
    wx.setStorageSync('my_phone', phone);
    this.lookup(phone);
  },

  lookup(phone) {
    this.setData({ loading: true, error: '' });
    wx.request({
      url: BASE_URL + '/api/bookings/lookup',
      method: 'POST',
      header: { 'Content-Type': 'application/json' },
      data: { phone },
      success: (res) => {
        if (res.statusCode === 200 && res.data && Array.isArray(res.data.bookings)) {
          const list = res.data.bookings.map(b => Object.assign({}, b, {
            statusText: (STATUS[b.status] || { text: b.status }).text,
            statusCls: (STATUS[b.status] || { cls: '' }).cls,
            canCancel: b.status === 'pending' || b.status === 'confirmed',
          }));
          // 按日期倒序、同日按时段倒序
          list.sort((a, b) => (b.date + (b.label || '')) > (a.date + (a.label || '')) ? 1 : -1);
          this.setData({ bookings: list, loading: false, searched: true });
        } else {
          this.setData({ loading: false, searched: true, error: (res.data && res.data.error) || '查询失败，请重试' });
        }
      },
      fail: () => {
        this.setData({ loading: false, searched: true, error: '网络异常，请检查网络后重试' });
      },
    });
  },

  cancel(e) {
    const id = e.currentTarget.dataset.id;
    const phone = (this.data.phone || '').trim();
    const that = this;
    wx.showModal({
      title: '取消预约',
      content: '确定取消这条预约吗？取消后时段将释放给其他人。',
      confirmText: '确定取消',
      confirmColor: '#d4380d',
      success(res) {
        if (!res.confirm) return;
        wx.request({
          url: BASE_URL + '/api/bookings/' + encodeURIComponent(id) + '/cancel',
          method: 'POST',
          header: { 'Content-Type': 'application/json' },
          data: { phone },
          success: (r) => {
            if (r.statusCode === 200) {
              wx.showToast({ title: '已取消', icon: 'success' });
              that.lookup(phone);
            } else if (r.statusCode === 403) {
              wx.showToast({ title: '手机号与下单人不一致', icon: 'none' });
            } else {
              wx.showToast({ title: (r.data && r.data.error) || '取消失败', icon: 'none' });
            }
          },
          fail: () => wx.showToast({ title: '网络异常', icon: 'none' }),
        });
      },
    });
  },

  goBook() {
    wx.switchTab({ url: '/pages/venues/venues' });
  },

  onPullDownRefresh() {
    const saved = wx.getStorageSync('my_phone') || '';
    if (saved && /^1\d{10}$/.test(saved)) {
      this.setData({ phone: saved });
      this.lookup(saved);
    }
    wx.stopPullDownRefresh();
  },
});
