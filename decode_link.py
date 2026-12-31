with open('C:/Users/user/Desktop/test_link_hex.txt', 'r') as f:
    hex_data = f.read().strip()
link = bytes.fromhex(hex_data).decode()
with open('C:/Users/user/Desktop/test_link_decoded.txt', 'w') as f:
    f.write(link)
print("Decoded link length:", len(link))
print("First 100 chars:", link[:100])
