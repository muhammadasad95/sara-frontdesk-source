// A scripted stand-in for the AI model, shared by the unit tests and the local stub server.
export function scripted(messages) {
  const users = messages.filter((m) => m.role === 'user');
  const last = (users[users.length - 1]?.content || '').toLowerCase();
  const all = messages.filter((m) => m.role !== 'system').map((m) => m.content).join('\n').toLowerCase();
  if (last.includes('0321')) return 'Thank you, Sana. The admissions office will confirm the visit time with you on WhatsApp.\n[[BOOK: name=Sana Iqbal; for=Campus visit, Class 1 (child: Zoya), Gulshan Block 9; when=Monday 30 November, 10:00 am; phone=0321 5556677]]';
  if (last.includes('sitecheck')) return 'SITE:' + (messages[0].content.includes('This chat is on the website') ? 'yes' : 'no');
  if (last.includes('factcheck')) return 'FACT:' + (messages[0].content.includes('ZEBRA-42') ? 'yes' : 'no');
  if (last.startsWith('(note from the system')) return 'Consultation ki fees Rs 1,500 hai. Kya main appointment book kar doon?';
  if (/[؀-ۿ]/.test(last)) return 'جی، کنسلٹیشن فیس Rs 1,500 ہے۔ کیا میں آپ کے لیے اپائنٹمنٹ بک کر دوں؟';
  if (last.includes('explode')) throw new Error('scripted failure');
  if (last.includes('human') || last.includes('staff')) return 'Of course. I am passing this to our team now.\n[[HANDOVER: Wants to speak to a team member]]';
  if (last.includes('location') || last.includes('where')) return 'We are at Plot 12, Main Road, Gulshan-e-Iqbal, Karachi. **Timings:** Mon to Sat, 11 am to 2 pm and 5 pm to 10 pm.\n[[LOCATION]]';
  if (last.includes('6 pm') || last.includes('6pm')) return 'Done, Ali. Your appointment is booked:\n*Root canal*, Saturday 28 November, 6:00 pm.\n\n[[BOOK: name=Ali Khan; for=Root canal consultation; when=Sat 28 Nov, 6:00 pm]]';
  if (last.includes('ali khan')) return 'Thank you, Ali. What is the visit for, and which day and time suit you?';
  if (last.includes('book')) return 'Sure! May I have your full name?';
  if (last.includes('fee') || last.includes('kitni')) return all.includes('kitni') ? 'Consultation ki fees Rs 1,500 hai. Kya main appointment book kar doon?' : 'A consultation is Rs 1,500 and scaling is Rs 5,000. Would you like to book?';
  return 'Happy to help. You can ask about fees, timings or book a visit.';
}
